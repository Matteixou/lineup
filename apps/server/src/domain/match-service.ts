/**
 * Cycle de vie d'une partie (F09, F11, F14, F15, F17) : chargement, planification, verrouillage,
 * résolution, reconnexion, abandon, fin de partie.
 *
 * Concurrence : toute mutation d'une partie (ordres, échéance, abandon, déconnexion) passe par
 * le verrou de la partie et relit l'état dans le magasin. Il n'y a pas de seconde copie en mémoire.
 * Les minuteries sont idempotentes : une échéance déclenchée pour un tour déjà résolu ne fait rien,
 * et une partie déjà close ne l'est pas deux fois.
 */
import {
  createInitialState,
  eventsFor,
  forfeit,
  otherSide,
  resolveTurnWithEvents,
  stateHash,
  viewFor,
  type GameMap,
  type MatchResult,
  type Order,
  type Side,
  type TurnOrders,
} from '@lineup/engine';
import type { MatchSnapshot, Opponent } from '@lineup/protocol';
import { eloDelta } from './elo';
import { DomainError } from './errors';
import type {
  Clock,
  Crypto,
  LiveMatch,
  LiveMatchStore,
  Locks,
  Logger,
  MatchMetrics,
  MatchRepository,
  Notifier,
  QueueEntry,
  Scheduler,
} from './ports';
import { noopMatchMetrics } from './ports';

const SIDES: readonly Side[] = ['A', 'B'];

export interface MatchTimings {
  /** Délai pour que les deux clients envoient `match:ready` (10 s). */
  readyMs: number;
  /** Durée de la planification d'un tour (30 s). */
  turnMs: number;
  /** Délai de grâce après une déconnexion, au-delà duquel le joueur perd (60 s). */
  graceMs: number;
}

export interface MatchServiceDeps {
  live: LiveMatchStore;
  matches: MatchRepository;
  clock: Clock;
  scheduler: Scheduler;
  locks: Locks;
  crypto: Crypto;
  notifier: Notifier;
  logger: Logger;
  map: GameMap;
  timings: MatchTimings;
  /** Mesures Prometheus ; aucune par défaut (tests). */
  metrics?: MatchMetrics;
}

type Finished = Extract<MatchResult, { status: 'finished' }>;

const deadlineKey = (matchId: string): string => `deadline:${matchId}`;
const graceKey = (matchId: string, side: Side): string => `grace:${matchId}:${side}`;
const lockKey = (matchId: string): string => `match:${matchId}`;

function sideOf(match: LiveMatch, userId: string): Side | null {
  if (match.players.A.userId === userId) return 'A';
  if (match.players.B.userId === userId) return 'B';
  return null;
}

function opponentOf(match: LiveMatch, side: Side): Opponent {
  const { username, elo } = match.players[otherSide(side)];
  return { username, elo };
}

export class MatchService {
  private readonly metrics: MatchMetrics;

  constructor(private readonly deps: MatchServiceDeps) {
    this.metrics = deps.metrics ?? noopMatchMetrics;
  }

  // --- Création et chargement ------------------------------------------------------------------

  /**
   * Crée la partie de deux joueurs appariés : le premier joue A. Renvoie false si l'un des deux
   * a déjà une partie en cours (réservation `user:{id}:active_match` refusée).
   */
  async start(first: QueueEntry, second: QueueEntry): Promise<boolean> {
    const { live, crypto } = this.deps;
    const matchId = crypto.uuid();
    if (!(await live.claimActiveMatch(first.userId, matchId))) return false;
    if (!(await live.claimActiveMatch(second.userId, matchId))) {
      await live.releaseActiveMatch(first.userId, matchId);
      return false;
    }
    try {
      await this.deps.locks.withLock(lockKey(matchId), () => this.create(matchId, first, second));
      return true;
    } catch (error) {
      await live.releaseActiveMatch(first.userId, matchId);
      await live.releaseActiveMatch(second.userId, matchId);
      throw error;
    }
  }

  private async create(matchId: string, first: QueueEntry, second: QueueEntry): Promise<void> {
    const { live, matches, clock, crypto, notifier, logger, map, timings } = this.deps;
    const seed = crypto.matchSeed();
    const state = createInitialState({ map, seed });
    const now = clock.now();
    const players = {
      A: { userId: first.userId, username: first.username, elo: first.elo },
      B: { userId: second.userId, username: second.username, elo: second.elo },
    };
    await matches.create({
      id: matchId,
      mapId: map.id,
      mapVersion: map.version,
      rulesVersion: state.rulesVersion,
      seed,
      ranked: first.ranked,
      startedAt: new Date(now),
      players: SIDES.map((side) => ({
        userId: players[side].userId,
        side,
        eloBefore: players[side].elo,
      })),
    });
    const match: LiveMatch = {
      id: matchId,
      ranked: first.ranked,
      seed,
      players,
      phase: 'waiting_ready',
      ready: { A: false, B: false },
      deadline: now + timings.readyMs,
      disconnectedAt: { A: null, B: null },
      state,
    };
    await live.save(match);
    this.scheduleDeadline(match);
    for (const side of SIDES) {
      notifier.send(players[side].userId, 'match:found', {
        matchId,
        side,
        ranked: match.ranked,
        opponent: opponentOf(match, side),
        map: state.map,
        readyDeadline: match.deadline,
        serverNow: clock.now(),
      });
    }
    logger.info({ matchId, ranked: match.ranked }, 'partie créée');
  }

  /** Le client a chargé la partie. Le premier tour commence quand les deux camps sont prêts. */
  async ready(userId: string, matchId: string): Promise<void> {
    await this.mutate(matchId, userId, async (match, side) => {
      if (match.phase !== 'waiting_ready') return; // déjà commencée : idempotent
      match.ready[side] = true;
      if (match.ready.A && match.ready.B) await this.startTurn(match);
      else await this.deps.live.save(match);
    });
  }

  // --- Tours -----------------------------------------------------------------------------------

  /**
   * Enregistre les ordres d'un joueur (une seule soumission par tour). Le camp vient de la session,
   * jamais du message. Les règles (portée, ligne de vue, propriétaire) sont vérifiées par le moteur
   * à la résolution : un ordre invalide y devient « tenir la position » et il est journalisé.
   */
  async submitOrders(
    userId: string,
    message: { matchId: string; turn: number; orders: Order[] },
  ): Promise<void> {
    const { live, clock, notifier } = this.deps;
    // Début de la mesure de diffusion (NF02) : l'attente du verrou de la partie compte aussi.
    const receivedAt = clock.now();
    await this.mutate(message.matchId, userId, async (match, side) => {
      if (match.phase !== 'planning') {
        throw new DomainError('wrong_phase', "La partie n'a pas encore commencé.");
      }
      if (message.turn !== match.state.turn) {
        throw new DomainError('wrong_turn', `Le tour en cours est le tour ${match.state.turn}.`);
      }
      if (clock.now() > match.deadline) {
        throw new DomainError('deadline_passed', 'Le temps de planification est écoulé.');
      }
      if (!(await live.submitOrders(match.id, message.turn, side, message.orders))) {
        throw new DomainError('already_submitted', 'Vos ordres sont déjà validés pour ce tour.');
      }
      notifier.send(match.players[otherSide(side)].userId, 'turn:opponent_locked', {
        matchId: match.id,
        turn: message.turn,
      });
      const submitted = await live.orders(match.id, message.turn);
      if (submitted.A && submitted.B) await this.resolve(match, receivedAt);
    });
  }

  /**
   * Résout le tour en cours avec les ordres reçus ; un camp sans ordres tient la position.
   * `lockedAt` : instant du verrouillage du tour, point de départ de la mesure de diffusion.
   */
  private async resolve(match: LiveMatch, lockedAt: number): Promise<void> {
    const { live, matches, clock, scheduler, notifier, logger } = this.deps;
    const turn = match.state.turn;
    const submitted = await live.orders(match.id, turn);
    const orders: TurnOrders = { A: submitted.A ?? [], B: submitted.B ?? [] };
    const computeStart = clock.now();
    const outcome = resolveTurnWithEvents(match.state, orders);
    const messages = SIDES.map((side) => ({
      side,
      payload: {
        matchId: match.id,
        turn,
        events: eventsFor(outcome.events, outcome.state, side),
        view: viewFor(outcome.state, side),
        score: { ...outcome.state.score },
        rejected: outcome.rejected
          .filter((r) => r.side === side)
          .map(({ order, reason }) => ({ order, reason })),
      },
    }));
    const resolutionMs = clock.now() - computeStart;
    for (const { side, reason } of outcome.rejected) {
      logger.warn(
        { matchId: match.id, turn, side, reason },
        'ordre refusé, remplacé par « tenir »',
      );
    }
    // Les ordres sont stockés tels que passés au moteur : un replay retombe sur le même état.
    await matches.appendTurn({
      matchId: match.id,
      turnNumber: turn,
      orders,
      stateHash: stateHash(outcome.state),
      resolvedAt: new Date(clock.now()),
    });
    match.state = outcome.state;
    scheduler.cancel(deadlineKey(match.id));
    await live.clearOrders(match.id, turn);
    for (const { side, payload } of messages) {
      notifier.send(match.players[side].userId, 'turn:resolved', payload);
    }
    this.metrics.turnResolved({ resolutionMs, broadcastMs: clock.now() - lockedAt });
    if (outcome.state.result.status === 'finished') await this.finish(match, outcome.state.result);
    else await this.startTurn(match);
  }

  private async startTurn(match: LiveMatch): Promise<void> {
    const { live, clock, notifier, timings } = this.deps;
    match.phase = 'planning';
    match.deadline = clock.now() + timings.turnMs;
    await live.save(match);
    this.scheduleDeadline(match);
    for (const side of SIDES) {
      notifier.send(match.players[side].userId, 'turn:start', {
        matchId: match.id,
        turn: match.state.turn,
        deadline: match.deadline,
        serverNow: clock.now(),
        view: viewFor(match.state, side),
      });
    }
  }

  private scheduleDeadline(match: LiveMatch): void {
    const expected = { phase: match.phase, turn: match.state.turn };
    const delay = Math.max(0, match.deadline - this.deps.clock.now());
    this.deps.scheduler.schedule(deadlineKey(match.id), delay, () =>
      this.onDeadline(match.id, expected),
    );
  }

  /** Échéance : annule une partie jamais chargée, ou résout le tour s'il est encore en cours. */
  private async onDeadline(
    matchId: string,
    expected: { phase: LiveMatch['phase']; turn: number },
  ): Promise<void> {
    await this.deps.locks.withLock(lockKey(matchId), async () => {
      const match = await this.deps.live.load(matchId);
      if (!match || match.phase !== expected.phase || match.state.turn !== expected.turn) return;
      if (match.phase === 'waiting_ready') await this.abort(match, 'chargement incomplet');
      else await this.resolve(match, match.deadline);
    });
  }

  // --- Abandon, déconnexion, reprise -----------------------------------------------------------

  async forfeit(userId: string, matchId: string): Promise<void> {
    await this.mutate(matchId, userId, async (match, side) => {
      this.deps.logger.info({ matchId, side }, 'abandon');
      await this.concede(match, side);
    });
  }

  /** Abandonne la partie en cours de l'utilisateur, s'il en a une (suppression du compte). */
  async forfeitActive(userId: string): Promise<void> {
    const matchId = await this.deps.live.activeMatch(userId);
    if (!matchId) return;
    try {
      await this.forfeit(userId, matchId);
    } catch (error) {
      if (!(error instanceof DomainError && error.code === 'not_in_match')) throw error;
      await this.deps.live.releaseActiveMatch(userId, matchId);
    }
  }

  /** Dernière connexion de l'utilisateur fermée : début du délai de grâce de 60 s. */
  async disconnected(userId: string): Promise<void> {
    const { live, clock, notifier, logger, timings } = this.deps;
    const matchId = await live.activeMatch(userId);
    if (!matchId) return;
    await this.deps.locks.withLock(lockKey(matchId), async () => {
      const match = await live.load(matchId);
      const side = match && sideOf(match, userId);
      if (!match || !side || match.disconnectedAt[side] !== null) return;
      // Une nouvelle connexion a pu s'ouvrir entre-temps (rechargement de page) : rien à faire.
      if (await notifier.isOnline(userId)) return;
      match.disconnectedAt[side] = clock.now();
      await live.save(match);
      this.scheduleGrace(match, side);
      notifier.send(match.players[otherSide(side)].userId, 'match:opponent_disconnected', {
        matchId,
        graceMs: timings.graceMs,
      });
      logger.info({ matchId, side }, 'joueur déconnecté, délai de grâce lancé');
    });
  }

  /** Nouvelle connexion de l'utilisateur : fin du délai de grâce s'il était en cours. */
  async connected(userId: string): Promise<void> {
    const matchId = await this.deps.live.activeMatch(userId);
    if (!matchId) return;
    await this.deps.locks.withLock(lockKey(matchId), async () => {
      const match = await this.deps.live.load(matchId);
      const side = match && sideOf(match, userId);
      if (match && side) await this.markConnected(match, side);
    });
  }

  /** Reprise après reconnexion (F14) : renvoie de quoi redessiner la partie. */
  async resume(userId: string, matchId: string): Promise<MatchSnapshot> {
    return this.mutate(matchId, userId, async (match, side) => {
      await this.markConnected(match, side);
      const submitted =
        match.phase === 'planning' ? await this.deps.live.orders(match.id, match.state.turn) : {};
      return {
        matchId: match.id,
        side,
        ranked: match.ranked,
        phase: match.phase,
        turn: match.state.turn,
        deadline: match.deadline,
        serverNow: this.deps.clock.now(),
        view: viewFor(match.state, side),
        map: match.state.map,
        opponent: opponentOf(match, side),
        ready: match.ready[side],
        locked: { mine: !!submitted[side], opponent: !!submitted[otherSide(side)] },
      };
    });
  }

  /** Partie en cours de l'utilisateur, s'il en a une. */
  activeMatchOf(userId: string): Promise<string | null> {
    return this.deps.live.activeMatch(userId);
  }

  private async markConnected(match: LiveMatch, side: Side): Promise<void> {
    if (match.disconnectedAt[side] === null) return;
    match.disconnectedAt[side] = null;
    await this.deps.live.save(match);
    this.deps.scheduler.cancel(graceKey(match.id, side));
    this.deps.notifier.send(match.players[otherSide(side)].userId, 'match:opponent_reconnected', {
      matchId: match.id,
    });
    this.deps.logger.info({ matchId: match.id, side }, 'joueur reconnecté');
  }

  private scheduleGrace(match: LiveMatch, side: Side): void {
    const since = match.disconnectedAt[side];
    if (since === null) return;
    const delay = Math.max(0, since + this.deps.timings.graceMs - this.deps.clock.now());
    this.deps.scheduler.schedule(graceKey(match.id, side), delay, () =>
      this.onGraceExpired(match.id, side),
    );
  }

  private async onGraceExpired(matchId: string, side: Side): Promise<void> {
    await this.deps.locks.withLock(lockKey(matchId), async () => {
      const match = await this.deps.live.load(matchId);
      if (!match || match.disconnectedAt[side] === null) return;
      if (await this.deps.notifier.isOnline(match.players[side].userId)) {
        await this.markConnected(match, side);
        return;
      }
      // Personne n'est là pour gagner : les deux camps sont partis au même instant (par exemple,
      // un redémarrage du serveur). L'ordre des minuteries ne doit pas désigner le perdant.
      const other: Side = side === 'A' ? 'B' : 'A';
      const since = match.disconnectedAt[side];
      const otherSince = match.disconnectedAt[other];
      if (
        otherSince !== null &&
        otherSince <= since &&
        !(await this.deps.notifier.isOnline(match.players[other].userId))
      ) {
        await this.abort(match, 'les deux joueurs absents au-delà du délai de grâce');
        return;
      }
      this.deps.logger.info({ matchId, side }, 'délai de grâce écoulé : défaite');
      await this.concede(match, side);
    });
  }

  /**
   * Reprise après un redémarrage du serveur (NF07) : reprogramme les échéances, et ouvre un délai
   * de grâce pour chaque joueur, refermé dès qu'il se reconnecte.
   */
  async recover(): Promise<number> {
    const { live, clock } = this.deps;
    let recovered = 0;
    for (const matchId of await live.listActive()) {
      await this.deps.locks.withLock(lockKey(matchId), async () => {
        const match = await live.load(matchId);
        if (!match) {
          await live.delete(matchId);
          return;
        }
        const now = clock.now();
        for (const side of SIDES) match.disconnectedAt[side] ??= now;
        await live.save(match);
        this.scheduleDeadline(match);
        for (const side of SIDES) this.scheduleGrace(match, side);
        recovered++;
      });
    }
    return recovered;
  }

  // --- Fin de partie ---------------------------------------------------------------------------

  private async concede(match: LiveMatch, side: Side): Promise<void> {
    const state = forfeit(match.state, side);
    match.state = state;
    await this.finish(match, state.result as Finished);
  }

  /** Écrit le résultat et l'ELO en une transaction, nettoie Redis, prévient les deux joueurs. */
  private async finish(match: LiveMatch, result: Finished): Promise<void> {
    const { matches, clock, notifier, logger } = this.deps;
    const winner = result.reason === 'draw' ? null : result.winner;
    const deltas = this.eloDeltas(match, winner);
    const turnsPlayed = match.state.turn - 1;
    const closed = await matches.close({
      matchId: match.id,
      status: 'finished',
      winnerUserId: winner ? match.players[winner].userId : null,
      endReason: result.reason,
      turnsPlayed,
      endedAt: new Date(clock.now()),
      players: SIDES.map((side) => ({
        userId: match.players[side].userId,
        eloDelta: deltas[side],
        eloAfter: match.players[side].elo + deltas[side],
        score: match.state.score[side],
      })),
    });
    await this.cleanup(match);
    if (!closed) {
      logger.warn({ matchId: match.id }, 'partie déjà close : fin ignorée');
      return;
    }
    for (const side of SIDES) {
      notifier.send(match.players[side].userId, 'match:end', {
        matchId: match.id,
        winner,
        reason: result.reason,
        eloDelta: deltas[side],
        score: { ...match.state.score },
        replayId: match.id,
      });
    }
    this.metrics.matchEnded('finished');
    logger.info(
      { matchId: match.id, winner, reason: result.reason, turnsPlayed },
      'partie terminée',
    );
  }

  /**
   * Partie annulée, sans effet sur l'ELO : un client ne l'a pas chargée à temps, ou les deux
   * joueurs sont absents au-delà du délai de grâce.
   */
  private async abort(match: LiveMatch, why: string): Promise<void> {
    const { matches, clock, notifier, logger } = this.deps;
    const closed = await matches.close({
      matchId: match.id,
      status: 'aborted',
      winnerUserId: null,
      endReason: null,
      turnsPlayed: match.state.turn - 1,
      endedAt: new Date(clock.now()),
      players: SIDES.map((side) => ({
        userId: match.players[side].userId,
        eloDelta: 0,
        eloAfter: match.players[side].elo,
        score: match.state.score[side],
      })),
    });
    await this.cleanup(match);
    if (!closed) return;
    for (const side of SIDES) {
      notifier.send(match.players[side].userId, 'match:end', {
        matchId: match.id,
        winner: null,
        reason: 'aborted',
        eloDelta: 0,
        score: { ...match.state.score },
        replayId: null,
      });
    }
    this.metrics.matchEnded('aborted');
    logger.info({ matchId: match.id, ready: match.ready }, `partie annulée : ${why}`);
  }

  private eloDeltas(match: LiveMatch, winner: Side | null): Record<Side, number> {
    if (!match.ranked) return { A: 0, B: 0 };
    const scoreA = winner === 'A' ? 1 : winner === 'B' ? 0 : 0.5;
    const deltaA = eloDelta(match.players.A.elo, match.players.B.elo, scoreA);
    return { A: deltaA, B: 0 - deltaA };
  }

  private async cleanup(match: LiveMatch): Promise<void> {
    const { live, scheduler } = this.deps;
    scheduler.cancel(deadlineKey(match.id));
    for (const side of SIDES) scheduler.cancel(graceKey(match.id, side));
    await live.delete(match.id);
    for (const side of SIDES) await live.releaseActiveMatch(match.players[side].userId, match.id);
  }

  // --- Outils ----------------------------------------------------------------------------------

  /** Verrouille la partie, la relit et vérifie que l'utilisateur y joue ; le camp vient de là. */
  private async mutate<T>(
    matchId: string,
    userId: string,
    fn: (match: LiveMatch, side: Side) => Promise<T>,
  ): Promise<T> {
    return this.deps.locks.withLock(lockKey(matchId), async () => {
      const match = await this.deps.live.load(matchId);
      const side = match && sideOf(match, userId);
      if (!match || !side) {
        throw new DomainError(
          'not_in_match',
          'Vous ne jouez pas cette partie, ou elle est terminée.',
        );
      }
      return fn(match, side);
    });
  }
}
