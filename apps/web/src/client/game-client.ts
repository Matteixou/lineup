import type { ErrorCode, LoginBody, RegisterBody } from '@lineup/protocol';
import {
  matchReducer,
  ordersToSend,
  stateFromSnapshot,
  createMatchState,
  type MatchAction,
} from '../game/match-state';
import { t, type MessageKey } from '../i18n';
import { ApiError, NetworkError, api as defaultApi, type ApiClient } from '../net/api';
import {
  createSocket,
  emitWithAck,
  type ClientAck,
  type ClientAckError,
  type LineupSocket,
} from '../net/realtime';
import { initialAppState, useApp, type AppState } from './store';

type Store = {
  getState: () => AppState;
  setState: (partial: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void;
};

const BOOT_RETRY_MS = 3_000;
const SERVER_KICK_RETRY_MS = 1_000;

/** Message lisible pour une erreur d'acquittement. */
export function ackErrorText(error: ClientAckError): string {
  return t(`error.socket.${error.code satisfies ErrorCode | 'timeout'}` as MessageKey);
}

/**
 * Chef d'orchestre du client : session (REST), temps réel (Socket.IO) et état de l'application.
 * Les composants React appellent ses méthodes et lisent le store ; ils ne parlent jamais au réseau.
 */
export class GameClient {
  private socket: LineupSocket | null = null;
  private resumeId: string | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private retriedAuth = false;
  private noticeId = 0;

  constructor(
    private readonly api: ApiClient = defaultApi,
    private readonly store: Store = useApp,
    private readonly socketFactory: (getToken: () => string | null) => LineupSocket = createSocket,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.api.onSessionChange((session) => {
      if (!session && this.store.getState().status === 'ready') this.reset('anonymous');
    });
  }

  // --- Session ---------------------------------------------------------------------------------

  /** Au chargement de la page : reprend la session à partir du cookie, s'il y en a une. */
  async boot(): Promise<void> {
    if (this.bootTimer) clearTimeout(this.bootTimer);
    this.store.setState({ status: 'booting' });
    try {
      const session = await this.api.refresh();
      if (!session) {
        this.store.setState({ status: 'anonymous' });
        return;
      }
      await this.enter();
    } catch (error) {
      if (isServerUnavailable(error)) {
        this.store.setState({ status: 'offline' });
        this.bootTimer = setTimeout(() => void this.boot(), BOOT_RETRY_MS);
        return;
      }
      this.store.setState({ status: 'anonymous' });
    }
  }

  async login(body: LoginBody): Promise<void> {
    await this.api.login(body);
    await this.enter();
  }

  async register(body: RegisterBody): Promise<void> {
    await this.api.register(body);
    await this.login({ email: body.email, password: body.password });
  }

  async logout(): Promise<void> {
    this.socket?.disconnect();
    try {
      await this.api.logout();
    } finally {
      this.reset('anonymous');
    }
  }

  async deleteAccount(): Promise<void> {
    await this.api.deleteAccount();
    this.reset('anonymous');
  }

  async refreshProfile(): Promise<void> {
    try {
      this.store.setState({ profile: await this.api.me() });
    } catch {
      // Le profil sera relu au prochain chargement.
    }
  }

  private async enter(): Promise<void> {
    const profile = await this.api.me();
    this.resumeId = profile.activeMatchId;
    this.store.setState({ status: 'ready', profile, notice: null });
    this.connect();
  }

  private reset(status: AppState['status']): void {
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
    this.resumeId = null;
    this.store.setState({ ...initialAppState, status });
  }

  // --- File d'attente --------------------------------------------------------------------------

  async joinQueue(ranked: boolean): Promise<void> {
    const ack = await this.emit('queue:join', { ranked });
    if (ack.ok) this.setQueue({ ranked, status: ack.data ?? null });
    else if (ack.error.code === 'already_in_match' && this.resumeId === null) await this.enter();
    else this.notify(ackErrorText(ack.error), 'error');
  }

  /**
   * L'appariement peut envoyer `match:found` avant la réponse à `queue:join` : une partie déjà
   * commencée l'emporte sur cette réponse.
   */
  private setQueue(queue: NonNullable<AppState['queue']>): void {
    this.store.setState((s) => (s.match ? {} : { queue }));
  }

  async leaveQueue(): Promise<void> {
    this.store.setState({ queue: null });
    const ack = await this.emit('queue:leave', null);
    if (!ack.ok && ack.error.code !== 'not_in_queue') this.notify(ackErrorText(ack.error), 'error');
  }

  // --- Partie ----------------------------------------------------------------------------------

  /** Action du joueur sur ses ordres (choix d'unité, de mode, d'ordre, de case visée). */
  dispatch(action: MatchAction): void {
    this.store.setState((s) => (s.match ? { match: matchReducer(s.match, action) } : {}));
  }

  /** Le plateau est prêt : le serveur peut démarrer la partie. */
  async ready(): Promise<void> {
    const match = this.store.getState().match;
    if (!match || match.ready) return;
    const ack = await this.emit('match:ready', { matchId: match.matchId });
    if (ack.ok) this.dispatch({ type: 'readyAcked' });
    else this.notify(ackErrorText(ack.error), 'error');
  }

  async submitOrders(): Promise<void> {
    const match = this.store.getState().match;
    if (!match || match.phase !== 'planning' || match.locked.mine) return;
    const orders = ordersToSend(match).map((o) =>
      o.type === 'move' ? { ...o, path: o.path.map((c) => [c[0], c[1]] as [number, number]) } : o,
    );
    const ack = await this.emit('turn:orders', {
      matchId: match.matchId,
      turn: match.turn,
      orders: orders as never,
    });
    if (ack.ok || ack.error.code === 'already_submitted') {
      this.dispatch({ type: 'lockedMine', turn: match.turn });
      return;
    }
    // Un refus qui arrive quand le tour est déjà passé ne concerne plus le joueur.
    if (this.store.getState().match?.turn === match.turn)
      this.notify(ackErrorText(ack.error), 'error');
  }

  async forfeit(): Promise<void> {
    const match = this.store.getState().match;
    if (!match) return;
    const ack = await this.emit('match:forfeit', { matchId: match.matchId });
    if (!ack.ok) this.notify(ackErrorText(ack.error), 'error');
  }

  animationDone(): void {
    this.dispatch({ type: 'animationDone' });
  }

  /** Après l'écran de fin : retour à l'accueil, avec l'ELO à jour. */
  leaveMatch(): void {
    this.resumeId = null;
    this.store.setState({ match: null });
    void this.refreshProfile();
  }

  dismissNotice(): void {
    this.store.setState({ notice: null });
  }

  notify(text: string, tone: 'info' | 'error' = 'info'): void {
    this.store.setState({ notice: { id: ++this.noticeId, text, tone } });
  }

  // --- Temps réel ------------------------------------------------------------------------------

  private connect(): void {
    if (this.socket) return;
    const socket = this.socketFactory(() => this.api.accessToken);
    this.socket = socket;
    this.store.setState({ connection: 'connecting' });

    socket.on('connect', () => {
      this.retriedAuth = false;
      this.store.setState({ connection: 'online' });
      void this.onConnected();
    });
    socket.on('disconnect', (reason) => {
      if (reason === 'io client disconnect') return;
      this.store.setState({ connection: 'reconnecting' });
      // Coupure décidée par le serveur (redémarrage) : Socket.IO ne se reconnecte pas seul.
      if (reason === 'io server disconnect') {
        setTimeout(() => socket.connect(), SERVER_KICK_RETRY_MS);
      }
    });
    socket.on('connect_error', (error) => {
      if (error.message !== 'unauthorized') return;
      void this.onUnauthorized(socket);
    });

    socket.on('queue:status', (status) => {
      this.store.setState((s) => (s.queue ? { queue: { ...s.queue, status } } : {}));
    });
    socket.on('match:found', (payload) => {
      this.resumeId = payload.matchId;
      this.store.setState({ queue: null, match: createMatchState(payload, this.now()) });
    });
    socket.on('turn:start', (payload) => {
      this.forMatch(payload.matchId, { type: 'turnStart', payload, receivedAt: this.now() });
    });
    socket.on('turn:opponent_locked', (payload) => {
      this.forMatch(payload.matchId, { type: 'opponentLocked', payload });
    });
    socket.on('turn:resolved', (payload) => {
      this.forMatch(payload.matchId, { type: 'resolved', payload });
    });
    socket.on('match:opponent_disconnected', (payload) => {
      this.forMatch(payload.matchId, {
        type: 'opponentDisconnected',
        payload,
        receivedAt: this.now(),
      });
    });
    socket.on('match:opponent_reconnected', (payload) => {
      this.forMatch(payload.matchId, { type: 'opponentReconnected' });
    });
    socket.on('match:end', (payload) => {
      this.forMatch(payload.matchId, { type: 'end', payload });
      this.resumeId = null;
      void this.refreshProfile();
    });

    socket.connect();
  }

  private forMatch(matchId: string, action: MatchAction): void {
    if (this.store.getState().match?.matchId === matchId) this.dispatch(action);
  }

  /** Après chaque (re)connexion : reprendre la partie en cours, ou revenir dans la file. */
  private async onConnected(): Promise<void> {
    const { match, queue } = this.store.getState();
    const matchId = match && match.phase !== 'ended' ? match.matchId : this.resumeId;
    if (matchId) {
      await this.resume(matchId);
      return;
    }
    if (queue) {
      // Le serveur retire de la file un joueur dont le socket se ferme.
      const ack = await this.emit('queue:join', { ranked: queue.ranked });
      if (ack.ok) {
        this.setQueue({ ranked: queue.ranked, status: ack.data ?? null });
        this.notify(t('queue.rejoined'));
      } else if (ack.error.code !== 'already_in_queue') {
        this.store.setState({ queue: null });
        this.notify(ackErrorText(ack.error), 'error');
      }
    }
  }

  private async resume(matchId: string): Promise<void> {
    const ack = await this.emit('match:resume', { matchId });
    if (ack.ok && ack.data) {
      const snapshot = ack.data;
      this.store.setState((s) => ({
        queue: null,
        match: stateFromSnapshot(snapshot, this.now(), s.match),
      }));
      return;
    }
    this.resumeId = null;
    if (!ack.ok && ack.error.code === 'not_in_match') {
      // La partie s'est terminée pendant la coupure : retour à l'accueil.
      this.store.setState((s) => (s.match?.phase === 'ended' ? {} : { match: null }));
      void this.refreshProfile();
    }
  }

  private async onUnauthorized(socket: LineupSocket): Promise<void> {
    if (this.retriedAuth) {
      this.reset('anonymous');
      return;
    }
    this.retriedAuth = true;
    const session = await this.api.refresh().catch(() => null);
    if (session) socket.connect();
    else this.reset('anonymous');
  }

  private async emit<E extends Parameters<typeof emitWithAck>[1]>(
    event: E,
    payload: Parameters<typeof emitWithAck<E>>[2],
  ): Promise<
    ClientAck<Awaited<ReturnType<typeof emitWithAck<E>>> extends ClientAck<infer T> ? T : never>
  > {
    if (!this.socket) {
      return { ok: false, error: { code: 'timeout', message: 'non connecté' } };
    }
    return emitWithAck(this.socket, event, payload);
  }
}

function isServerUnavailable(error: unknown): boolean {
  return error instanceof NetworkError || (error instanceof ApiError && error.status >= 500);
}

export const client = new GameClient();
