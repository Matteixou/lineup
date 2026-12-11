/**
 * File d'attente et appariement (F06, F07).
 *
 * Règles de gestion : écart d'ELO de ± 100 au départ, élargi de 50 toutes les 10 s d'attente ;
 * un joueur n'est qu'une fois dans la file et n'a qu'une partie en cours.
 */
import type { QueueStatus } from '@lineup/protocol';
import { DomainError } from './errors';
import type {
  Clock,
  LiveMatchStore,
  Locks,
  Logger,
  Notifier,
  QueueEntry,
  QueueStore,
  UserRepository,
} from './ports';

export const MATCHMAKING = { baseRange: 100, widenBy: 50, widenEveryMs: 10_000 } as const;

/** Écart d'ELO accepté après `waitedMs` d'attente. */
export function eloRange(waitedMs: number): number {
  const steps = Math.floor(Math.max(0, waitedMs) / MATCHMAKING.widenEveryMs);
  return MATCHMAKING.baseRange + MATCHMAKING.widenBy * steps;
}

export interface PairingOptions {
  /**
   * Autorise une partie classée entre deux comptes de même IP. Le cahier des charges l'interdit
   * (anti multi-comptes) : désactivé en production, activé en développement et en test, où tous
   * les clients viennent de 127.0.0.1.
   */
  allowSameIpRanked: boolean;
}

const byJoinOrder = (a: QueueEntry, b: QueueEntry): number =>
  a.joinedAt - b.joinedAt || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);

/**
 * Apparie la file, du joueur qui attend depuis le plus longtemps au plus récent.
 * Chacun prend l'adversaire compatible d'ELO le plus proche (à égalité, celui qui attend le plus).
 * Deux joueurs sont compatibles si leur écart tient dans la fourchette du plus patient des deux.
 * Le premier de chaque paire est celui qui attendait le plus. Résultat déterministe.
 */
export function findPairs(
  entries: readonly QueueEntry[],
  now: number,
  options: PairingOptions,
): [QueueEntry, QueueEntry][] {
  const waiting = [...entries].sort(byJoinOrder);
  const paired = new Set<string>();
  const pairs: [QueueEntry, QueueEntry][] = [];
  for (const p of waiting) {
    if (paired.has(p.userId)) continue;
    let best: QueueEntry | null = null;
    for (const q of waiting) {
      if (q.userId === p.userId || paired.has(q.userId) || q.ranked !== p.ranked) continue;
      if (p.ranked && !options.allowSameIpRanked && p.ip === q.ip) continue;
      const gap = Math.abs(p.elo - q.elo);
      const range = Math.max(eloRange(now - p.joinedAt), eloRange(now - q.joinedAt));
      if (gap > range) continue;
      if (best === null || gap < Math.abs(p.elo - best.elo)) best = q;
    }
    if (best) {
      paired.add(p.userId);
      paired.add(best.userId);
      pairs.push([p, best]);
    }
  }
  return pairs;
}

/** Position (à partir de 1) d'une entrée dans sa file (classée ou non), par ordre d'arrivée. */
export function queueStatus(
  entry: QueueEntry,
  entries: readonly QueueEntry[],
  now: number,
): QueueStatus {
  const sameQueue = entries.filter((e) => e.ranked === entry.ranked).sort(byJoinOrder);
  const index = sameQueue.findIndex((e) => e.userId === entry.userId);
  const waitedMs = Math.max(0, now - entry.joinedAt);
  return { position: index + 1, waitedMs, eloRange: eloRange(waitedMs) };
}

export interface MatchmakerDeps {
  queue: QueueStore;
  live: LiveMatchStore;
  users: UserRepository;
  clock: Clock;
  locks: Locks;
  notifier: Notifier;
  logger: Logger;
  /** Crée la partie ; false si l'un des deux joueurs a déjà une partie en cours. */
  startMatch: (first: QueueEntry, second: QueueEntry) => Promise<boolean>;
  options: PairingOptions & { statusEveryMs: number };
}

/** Toutes les opérations sur la file passent par ce verrou : pas d'appariement pendant un départ. */
const QUEUE_LOCK = 'queue';

export class Matchmaker {
  private ticking = false;
  private readonly lastStatusAt = new Map<string, number>();

  constructor(private readonly deps: MatchmakerDeps) {}

  async join(userId: string, ranked: boolean, ip: string): Promise<QueueStatus> {
    const { queue, live, users, clock, logger } = this.deps;
    return this.deps.locks.withLock(QUEUE_LOCK, async () => {
      const user = await users.findById(userId);
      if (!user || user.deletedAt || user.bannedAt) {
        throw new DomainError('unauthorized', 'Compte introuvable ou suspendu.');
      }
      if (await live.activeMatch(userId)) {
        throw new DomainError('already_in_match', 'Vous avez déjà une partie en cours.');
      }
      const entry: QueueEntry = {
        userId,
        username: user.username,
        elo: user.elo,
        ranked,
        ip,
        joinedAt: clock.now(),
      };
      if (!(await queue.add(entry))) {
        throw new DomainError('already_in_queue', "Vous êtes déjà dans la file d'attente.");
      }
      this.lastStatusAt.set(userId, entry.joinedAt);
      logger.info({ userId, ranked }, 'file rejointe');
      return queueStatus(entry, await queue.entries(), entry.joinedAt);
    });
  }

  async leave(userId: string): Promise<void> {
    if (!(await this.leaveIfQueued(userId))) {
      throw new DomainError('not_in_queue', "Vous n'êtes pas dans la file d'attente.");
    }
  }

  /**
   * Au démarrage du serveur, aucun client n'est encore connecté : la file héritée d'avant le
   * redémarrage est vidée, sinon des joueurs absents seraient appariés. Chacun la rejoint en
   * se reconnectant.
   */
  async reset(): Promise<number> {
    return this.deps.locks.withLock(QUEUE_LOCK, async () => {
      const entries = await this.deps.queue.entries();
      for (const entry of entries) await this.deps.queue.remove(entry.userId);
      this.lastStatusAt.clear();
      return entries.length;
    });
  }

  /** Retire l'utilisateur de la file s'il y est (déconnexion, suppression du compte). */
  async leaveIfQueued(userId: string): Promise<boolean> {
    return this.deps.locks.withLock(QUEUE_LOCK, async () => {
      this.lastStatusAt.delete(userId);
      const removed = await this.deps.queue.remove(userId);
      if (removed) this.deps.logger.info({ userId }, 'file quittée');
      return removed;
    });
  }

  /** Un passage d'appariement. Non réentrant : un passage lent n'en empile pas d'autres. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.deps.locks.withLock(QUEUE_LOCK, () => this.pairAndNotify());
    } finally {
      this.ticking = false;
    }
  }

  private async pairAndNotify(): Promise<void> {
    const { queue, live, clock, logger, notifier, options } = this.deps;
    const now = clock.now();
    for (const [first, second] of findPairs(await queue.entries(), now, options)) {
      await queue.remove(first.userId);
      await queue.remove(second.userId);
      this.lastStatusAt.delete(first.userId);
      this.lastStatusAt.delete(second.userId);
      let started = false;
      try {
        started = await this.deps.startMatch(first, second);
      } catch (error) {
        logger.error({ err: error }, 'création de partie impossible');
      }
      if (started) continue;
      // Échec : on remet dans la file ceux qui n'ont pas de partie, à leur place d'origine.
      for (const entry of [first, second]) {
        if (!(await live.activeMatch(entry.userId))) {
          await queue.add(entry);
          this.lastStatusAt.set(entry.userId, now);
        }
      }
    }

    const entries = await queue.entries();
    const queued = new Set(entries.map((e) => e.userId));
    for (const userId of this.lastStatusAt.keys()) {
      if (!queued.has(userId)) this.lastStatusAt.delete(userId);
    }
    for (const entry of entries) {
      const last = this.lastStatusAt.get(entry.userId) ?? entry.joinedAt;
      if (now - last < options.statusEveryMs) continue;
      this.lastStatusAt.set(entry.userId, now);
      notifier.send(entry.userId, 'queue:status', queueStatus(entry, entries, now));
    }
  }
}
