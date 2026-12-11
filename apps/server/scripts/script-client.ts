/**
 * Client « script » : un joueur sans interface, qui parle au serveur par HTTP et Socket.IO
 * exactement comme le fera le navigateur. Il garde chaque paquet reçu (événements et
 * acquittements) pour que les tests puissent vérifier qu'aucune information cachée ne fuit.
 */
import {
  API_PREFIX,
  MAX_MESSAGES_PER_SECOND,
  WS_NAMESPACE,
  type Ack,
  type AuthResponse,
  type ClientAckData,
  type ClientEventName,
  type ClientToServerEvents,
  type GameMap,
  type MatchEnd,
  type MatchFound,
  type PlayerView,
  type ServerEventName,
  type ServerEventPayload,
  type ServerToClientEvents,
  type Side,
  type TurnResolved,
} from '@lineup/protocol';
import type { Order } from '@lineup/engine';
import { io, type Socket } from 'socket.io-client';

export interface Credentials {
  username: string;
  email: string;
  password: string;
}

export interface Packet {
  event: string;
  payload: unknown;
}

export interface HttpResult<T = unknown> {
  status: number;
  body: T;
  headers: Headers;
}

type Waiter = { match: (p: Packet) => boolean; resolve: (p: Packet) => void };

export class ScriptClient {
  accessToken: string | null = null;
  refreshCookie: string | null = null;
  userId: string | null = null;
  socket: Socket<ServerToClientEvents, ClientToServerEvents> | null = null;
  /** Tout ce que le serveur a envoyé à ce client, dans l'ordre. */
  readonly packets: Packet[] = [];
  private readonly consumed = new Set<Packet>();
  /** Heures des derniers envois : le serveur coupe au-delà de 10 messages par seconde. */
  private readonly sentAt: number[] = [];
  private waiters: Waiter[] = [];

  constructor(
    readonly baseUrl: string,
    readonly credentials: Credentials,
  ) {}

  // --- HTTP ------------------------------------------------------------------------------------

  async request<T = unknown>(
    method: string,
    path: string,
    options: {
      body?: unknown;
      auth?: boolean;
      cookie?: boolean;
      headers?: Record<string, string>;
    } = {},
  ): Promise<HttpResult<T>> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.auth && this.accessToken) headers.authorization = `Bearer ${this.accessToken}`;
    if (options.cookie && this.refreshCookie) headers.cookie = this.refreshCookie;
    const response = await fetch(`${this.baseUrl}${API_PREFIX}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const setCookie = response.headers.getSetCookie().find((c) => c.startsWith('lineup_rt='));
    if (setCookie) {
      const value = setCookie.split(';')[0] ?? '';
      this.refreshCookie = value === 'lineup_rt=' ? null : value;
    }
    const text = await response.text();
    const body = (text ? JSON.parse(text) : null) as T;
    return { status: response.status, body, headers: response.headers };
  }

  async register(): Promise<HttpResult<{ id: string; username: string }>> {
    const result = await this.request<{ id: string; username: string }>('POST', '/auth/register', {
      body: this.credentials,
    });
    if (result.status === 201) this.userId = result.body.id;
    return result;
  }

  async login(): Promise<HttpResult<AuthResponse>> {
    const result = await this.request<AuthResponse>('POST', '/auth/login', {
      body: { email: this.credentials.email, password: this.credentials.password },
    });
    if (result.status === 200) {
      this.accessToken = result.body.accessToken;
      this.userId = result.body.user.id;
    }
    return result;
  }

  /** Inscription puis connexion ; échoue bruyamment si l'une des deux échoue. */
  async signUp(): Promise<this> {
    const registered = await this.register();
    if (registered.status !== 201) throw new Error(`inscription : HTTP ${registered.status}`);
    const logged = await this.login();
    if (logged.status !== 200) throw new Error(`connexion : HTTP ${logged.status}`);
    return this;
  }

  // --- WebSocket -------------------------------------------------------------------------------

  /** Ouvre le socket. Le jeton est relu à chaque tentative : une reconnexion prend le plus récent. */
  connect(): Promise<void> {
    this.socket?.disconnect();
    const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(
      `${this.baseUrl}${WS_NAMESPACE}`,
      {
        auth: (cb) => {
          cb({ token: this.accessToken });
        },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      },
    );
    this.socket = socket;
    socket.onAny((event: string, payload: unknown) => {
      this.record({ event, payload });
    });
    return new Promise((resolve, reject) => {
      socket.once('connect', () => {
        resolve();
      });
      socket.once('connect_error', (error) => {
        reject(error);
      });
    });
  }

  disconnect(): void {
    this.socket?.disconnect();
    this.socket = null;
  }

  async emit<E extends ClientEventName>(
    event: E,
    payload?: unknown,
    timeoutMs = 5_000,
  ): Promise<Ack<ClientAckData[E]>> {
    if (!this.socket) throw new Error('socket non connecté');
    await this.throttle();
    const emitter = this.socket.timeout(timeoutMs) as unknown as {
      emitWithAck(event: string, payload: unknown): Promise<Ack<ClientAckData[E]>>;
    };
    const ack = await emitter.emitWithAck(event, payload ?? null);
    this.packets.push({ event: `ack:${event}`, payload: ack });
    return ack;
  }

  /** Au plus MAX_MESSAGES_PER_SECOND - 1 envois sur toute fenêtre glissante d'une seconde. */
  private async throttle(): Promise<void> {
    for (;;) {
      const now = Date.now();
      while (this.sentAt.length > 0 && now - (this.sentAt[0] ?? 0) >= 1_000) this.sentAt.shift();
      if (this.sentAt.length < MAX_MESSAGES_PER_SECOND - 1) break;
      await new Promise((resolve) =>
        setTimeout(resolve, 1_000 - (now - (this.sentAt[0] ?? now)) + 5),
      );
    }
    this.sentAt.push(Date.now());
  }

  private record(packet: Packet): void {
    this.packets.push(packet);
    const waiter = this.waiters.find((w) => w.match(packet));
    if (waiter) {
      this.waiters = this.waiters.filter((w) => w !== waiter);
      this.consumed.add(packet);
      waiter.resolve(packet);
    }
  }

  /**
   * Attend le prochain événement (parmi `events`) non encore consommé, y compris s'il est déjà
   * arrivé : pas de course entre l'envoi d'une commande et l'attente de sa conséquence.
   */
  waitForAny(
    events: readonly ServerEventName[],
    predicate: (p: Packet) => boolean = () => true,
    timeoutMs = 10_000,
  ): Promise<Packet> {
    const match = (p: Packet): boolean =>
      !this.consumed.has(p) && (events as readonly string[]).includes(p.event) && predicate(p);
    const ready = this.packets.find(match);
    if (ready) {
      this.consumed.add(ready);
      return Promise.resolve(ready);
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        match,
        resolve: (p) => {
          clearTimeout(timer);
          resolve(p);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(
          new Error(`${this.credentials.username} : pas de ${events.join('/')} en ${timeoutMs} ms`),
        );
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async waitFor<E extends ServerEventName>(
    event: E,
    predicate: (payload: ServerEventPayload<E>) => boolean = () => true,
    timeoutMs?: number,
  ): Promise<ServerEventPayload<E>> {
    const packet = await this.waitForAny(
      [event],
      (p) => predicate(p.payload as ServerEventPayload<E>),
      timeoutMs,
    );
    return packet.payload as ServerEventPayload<E>;
  }

  received<E extends ServerEventName>(event: E): ServerEventPayload<E>[] {
    return this.packets
      .filter((p) => p.event === event)
      .map((p) => p.payload as ServerEventPayload<E>);
  }

  // --- Partie ----------------------------------------------------------------------------------

  /**
   * Joue une partie entière : se déclare prêt, puis donne ses ordres à chaque début de tour,
   * jusqu'à `match:end`. `onResolved` reçoit chaque résolution (affichage console).
   */
  async playMatch(
    strategy: (view: PlayerView, map: GameMap, side: Side) => Order[],
    onResolved?: (resolved: TurnResolved, found: MatchFound) => void,
  ): Promise<MatchEnd> {
    const found = await this.waitFor('match:found');
    const ready = await this.emit('match:ready', { matchId: found.matchId });
    if (!ready.ok) throw new Error(`match:ready refusé : ${ready.error.code}`);
    for (;;) {
      const packet = await this.waitForAny(
        ['turn:start', 'turn:resolved', 'match:end'],
        (p) => (p.payload as { matchId?: string }).matchId === found.matchId,
        60_000,
      );
      if (packet.event === 'match:end') return packet.payload as MatchEnd;
      if (packet.event === 'turn:resolved') {
        onResolved?.(packet.payload as TurnResolved, found);
        continue;
      }
      const start = packet.payload as ServerEventPayload<'turn:start'>;
      const orders = strategy(start.view, found.map, found.side);
      // Refus possible si la partie vient de se terminer : la boucle verra match:end.
      await this.emit('turn:orders', { matchId: found.matchId, turn: start.turn, orders });
    }
  }
}

/** Identifiants uniques (pseudo alphanumérique de 3 à 20 caractères). */
export function freshCredentials(prefix: string, unique: string | number): Credentials {
  const username = `${prefix}${unique}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 20);
  return {
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'motdepasse-de-test',
  };
}
