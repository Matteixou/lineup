/**
 * Ports en mémoire pour tester le domaine sans Docker. Les états sont sérialisés en JSON comme
 * dans Redis : une mutation oubliée (sans `save`) se voit dans les tests.
 */
import { createHash } from 'node:crypto';
import type { Order, Side } from '@lineup/engine';
import type { ServerEventName, ServerEventPayload } from '@lineup/protocol';
import { DomainError } from '../../src/domain/errors';
import type {
  AccessClaims,
  AccessTokens,
  AttemptLimiter,
  Clock,
  Crypto,
  LiveMatch,
  LiveMatchStore,
  Logger,
  MatchClosing,
  MatchRepository,
  NewMatchRecord,
  Notifier,
  PasswordHasher,
  QueueEntry,
  QueueStore,
  RefreshTokenRecord,
  RefreshTokenRepository,
  ReplayRecord,
  Scheduler,
  TurnRecord,
  UserRecord,
  UserRepository,
  UserStats,
} from '../../src/domain/ports';

export class FakeClock implements Clock {
  constructor(public time = 1_000_000) {}
  now(): number {
    return this.time;
  }
}

/** Minuteries pilotées par le test : `advance` exécute les tâches échues dans l'ordre. */
export class ManualScheduler implements Scheduler {
  readonly tasks = new Map<string, { at: number; task: () => Promise<void> }>();

  constructor(private readonly clock: FakeClock) {}

  schedule(key: string, delayMs: number, task: () => Promise<void>): void {
    this.tasks.set(key, { at: this.clock.time + delayMs, task });
  }

  cancel(key: string): void {
    this.tasks.delete(key);
  }

  async advance(ms: number): Promise<void> {
    const target = this.clock.time + ms;
    for (;;) {
      let next: [string, { at: number; task: () => Promise<void> }] | null = null;
      for (const entry of this.tasks) {
        if (entry[1].at <= target && (!next || entry[1].at < next[1].at)) next = entry;
      }
      if (!next) break;
      this.tasks.delete(next[0]);
      this.clock.time = Math.max(this.clock.time, next[1].at);
      await next[1].task();
    }
    this.clock.time = target;
  }
}

export class RecordingNotifier implements Notifier {
  readonly sent: { userId: string; event: ServerEventName; payload: unknown }[] = [];
  readonly online = new Set<string>();

  send<E extends ServerEventName>(userId: string, event: E, payload: ServerEventPayload<E>): void {
    this.sent.push({ userId, event, payload: structuredClone(payload) });
  }

  isOnline(userId: string): Promise<boolean> {
    return Promise.resolve(this.online.has(userId));
  }

  of<E extends ServerEventName>(userId: string, event: E): ServerEventPayload<E>[] {
    return this.sent
      .filter((m) => m.userId === userId && m.event === event)
      .map((m) => m.payload as ServerEventPayload<E>);
  }

  last<E extends ServerEventName>(userId: string, event: E): ServerEventPayload<E> | undefined {
    return this.of(userId, event).at(-1);
  }
}

export class RecordingLogger implements Logger {
  readonly lines: { level: string; obj: object; msg: string }[] = [];
  info(obj: object, msg: string): void {
    this.lines.push({ level: 'info', obj, msg });
  }
  warn(obj: object, msg: string): void {
    this.lines.push({ level: 'warn', obj, msg });
  }
  error(obj: object, msg: string): void {
    this.lines.push({ level: 'error', obj, msg });
  }
}

export function fakeCrypto(): Crypto {
  let n = 0;
  return {
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    matchSeed: () => '42',
    opaqueToken: () => `token-${++n}`,
    sha256: (text) => createHash('sha256').update(text).digest('hex'),
  };
}

export const plainHasher: PasswordHasher = {
  hash: (password) => Promise.resolve(`plain:${password}`),
  verify: (hash, password) => Promise.resolve(hash === `plain:${password}`),
};

export class FakeAccessTokens implements AccessTokens {
  sign(claims: AccessClaims): Promise<{ token: string; expiresIn: number }> {
    return Promise.resolve({ token: `jwt:${claims.userId}:${claims.username}`, expiresIn: 900 });
  }
  verify(token: string): Promise<AccessClaims | null> {
    const [prefix, userId, username] = token.split(':');
    return Promise.resolve(prefix === 'jwt' && userId && username ? { userId, username } : null);
  }
}

export class MemoryLiveMatchStore implements LiveMatchStore {
  readonly states = new Map<string, string>();
  readonly pending = new Map<string, Partial<Record<Side, string>>>();
  readonly active = new Map<string, string>();

  load(matchId: string): Promise<LiveMatch | null> {
    const raw = this.states.get(matchId);
    return Promise.resolve(raw === undefined ? null : (JSON.parse(raw) as LiveMatch));
  }
  save(match: LiveMatch): Promise<void> {
    this.states.set(match.id, JSON.stringify(match));
    return Promise.resolve();
  }
  delete(matchId: string): Promise<void> {
    this.states.delete(matchId);
    for (const key of this.pending.keys())
      if (key.startsWith(`${matchId}:`)) this.pending.delete(key);
    return Promise.resolve();
  }
  listActive(): Promise<string[]> {
    return Promise.resolve([...this.states.keys()]);
  }
  submitOrders(matchId: string, turn: number, side: Side, orders: Order[]): Promise<boolean> {
    const key = `${matchId}:${turn}`;
    const entry = this.pending.get(key) ?? {};
    if (entry[side] !== undefined) return Promise.resolve(false);
    entry[side] = JSON.stringify(orders);
    this.pending.set(key, entry);
    return Promise.resolve(true);
  }
  orders(matchId: string, turn: number): Promise<Partial<Record<Side, Order[]>>> {
    const entry = this.pending.get(`${matchId}:${turn}`) ?? {};
    const out: Partial<Record<Side, Order[]>> = {};
    if (entry.A !== undefined) out.A = JSON.parse(entry.A) as Order[];
    if (entry.B !== undefined) out.B = JSON.parse(entry.B) as Order[];
    return Promise.resolve(out);
  }
  clearOrders(matchId: string, turn: number): Promise<void> {
    this.pending.delete(`${matchId}:${turn}`);
    return Promise.resolve();
  }
  claimActiveMatch(userId: string, matchId: string): Promise<boolean> {
    if (this.active.has(userId)) return Promise.resolve(false);
    this.active.set(userId, matchId);
    return Promise.resolve(true);
  }
  activeMatch(userId: string): Promise<string | null> {
    return Promise.resolve(this.active.get(userId) ?? null);
  }
  releaseActiveMatch(userId: string, matchId: string): Promise<void> {
    if (this.active.get(userId) === matchId) this.active.delete(userId);
    return Promise.resolve();
  }
}

export class MemoryQueueStore implements QueueStore {
  readonly items = new Map<string, QueueEntry>();
  add(entry: QueueEntry): Promise<boolean> {
    if (this.items.has(entry.userId)) return Promise.resolve(false);
    this.items.set(entry.userId, { ...entry });
    return Promise.resolve(true);
  }
  remove(userId: string): Promise<boolean> {
    return Promise.resolve(this.items.delete(userId));
  }
  get(userId: string): Promise<QueueEntry | null> {
    return Promise.resolve(this.items.get(userId) ?? null);
  }
  entries(): Promise<QueueEntry[]> {
    return Promise.resolve([...this.items.values()].map((e) => ({ ...e })));
  }
}

interface StoredMatch {
  record: NewMatchRecord;
  turns: TurnRecord[];
  closing: MatchClosing | null;
}

export class MemoryMatchRepository implements MatchRepository {
  readonly matches = new Map<string, StoredMatch>();
  closeCalls = 0;

  create(match: NewMatchRecord): Promise<void> {
    this.matches.set(match.id, { record: structuredClone(match), turns: [], closing: null });
    return Promise.resolve();
  }
  appendTurn(turn: TurnRecord): Promise<void> {
    this.matches.get(turn.matchId)?.turns.push(structuredClone(turn));
    return Promise.resolve();
  }
  close(closing: MatchClosing): Promise<boolean> {
    this.closeCalls++;
    const stored = this.matches.get(closing.matchId);
    if (!stored || stored.closing) return Promise.resolve(false);
    stored.closing = structuredClone(closing);
    return Promise.resolve(true);
  }
  replay(): Promise<ReplayRecord | null> {
    return Promise.resolve(null);
  }
}

export function userRecord(partial: Partial<UserRecord> & { id: string }): UserRecord {
  return {
    username: `user${partial.id}`,
    email: `${partial.id}@example.test`,
    passwordHash: 'plain:motdepasse-solide',
    elo: 1000,
    role: 'player',
    bannedAt: null,
    deletedAt: null,
    createdAt: new Date(0),
    ...partial,
  };
}

export class MemoryUserRepository implements UserRepository {
  readonly users = new Map<string, UserRecord>();
  private next = 0;

  add(user: UserRecord): UserRecord {
    this.users.set(user.id, user);
    return user;
  }
  create(data: { username: string; email: string; passwordHash: string }): Promise<UserRecord> {
    for (const u of this.users.values()) {
      if (u.username === data.username) {
        return Promise.reject(new DomainError('conflict', 'pseudo pris', { field: 'username' }));
      }
      if (u.email === data.email) {
        return Promise.reject(new DomainError('conflict', 'e-mail pris', { field: 'email' }));
      }
    }
    return Promise.resolve(this.add(userRecord({ id: `u${++this.next}`, ...data })));
  }
  findById(id: string): Promise<UserRecord | null> {
    return Promise.resolve(this.users.get(id) ?? null);
  }
  findByEmail(email: string): Promise<UserRecord | null> {
    return Promise.resolve([...this.users.values()].find((u) => u.email === email) ?? null);
  }
  findByUsername(username: string): Promise<UserRecord | null> {
    return Promise.resolve([...this.users.values()].find((u) => u.username === username) ?? null);
  }
  stats(): Promise<UserStats> {
    return Promise.resolve({ played: 0, wins: 0, losses: 0, draws: 0 });
  }
  anonymize(id: string, at: Date, tombstone: string): Promise<void> {
    const user = this.users.get(id);
    if (user) {
      Object.assign(user, { username: tombstone, email: null, passwordHash: null, deletedAt: at });
    }
    return Promise.resolve();
  }
}

export class MemoryRefreshTokenRepository implements RefreshTokenRepository {
  readonly tokens = new Map<string, RefreshTokenRecord & { tokenHash: string }>();

  create(data: {
    id: string;
    userId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
  }): Promise<void> {
    this.tokens.set(data.id, { ...data, revokedAt: null });
    return Promise.resolve();
  }
  findByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const found = [...this.tokens.values()].find((t) => t.tokenHash === tokenHash);
    return Promise.resolve(found ? { ...found } : null);
  }
  revoke(id: string, at: Date): Promise<boolean> {
    const token = this.tokens.get(id);
    if (!token || token.revokedAt) return Promise.resolve(false);
    token.revokedAt = at;
    return Promise.resolve(true);
  }
  revokeFamily(familyId: string, at: Date): Promise<void> {
    for (const t of this.tokens.values()) if (t.familyId === familyId) t.revokedAt ??= at;
    return Promise.resolve();
  }
}

/** Compteurs d'échecs sur l'horloge de test. */
export class MemoryAttemptLimiter implements AttemptLimiter {
  private readonly counters = new Map<string, { count: number; until: number }>();
  private readonly blocks = new Map<string, number>();

  constructor(private readonly clock: Clock) {}

  blockedFor(key: string): Promise<number> {
    return Promise.resolve(Math.max(0, (this.blocks.get(key) ?? 0) - this.clock.now()));
  }
  recordFailure(key: string, limit: number, windowMs: number, blockMs: number): Promise<void> {
    const now = this.clock.now();
    const current = this.counters.get(key);
    const counter = current && current.until > now ? current : { count: 0, until: now + windowMs };
    counter.count++;
    this.counters.set(key, counter);
    if (counter.count >= limit) {
      this.blocks.set(key, now + blockMs);
      this.counters.delete(key);
    }
    return Promise.resolve();
  }
  reset(key: string): Promise<void> {
    this.counters.delete(key);
    return Promise.resolve();
  }
}
