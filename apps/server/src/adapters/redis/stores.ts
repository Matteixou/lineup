/**
 * Magasins Redis (cahier des charges, section 6) : file d'attente, parties en cours, compteurs.
 *
 * | Clé                         | Type       | Contenu                                  | Durée   |
 * | --------------------------- | ---------- | ---------------------------------------- | ------- |
 * | mm:queue:{ranked|casual}    | sorted set | userId trié par ELO                      | —       |
 * | mm:joined:{userId}          | string     | entrée de file (dont l'heure d'arrivée)  | 10 min  |
 * | match:{id}:state            | string     | état complet de la partie (JSON)         | 2 h     |
 * | match:{id}:orders:{turn}    | hash       | ordres reçus par camp                    | 5 min   |
 * | matches:active              | set        | parties à reprendre au redémarrage       | —       |
 * | user:{id}:active_match      | string     | identifiant de la partie en cours        | 2 h     |
 * | ratelimit:{ip}:{route}      | string     | compteur d'échecs, puis `:blocked`       | 1/15 min|
 */
import type { Order, Side } from '@lineup/engine';
import type { Redis } from 'ioredis';
import type {
  AttemptLimiter,
  LiveMatch,
  LiveMatchStore,
  QueueEntry,
  QueueStore,
} from '../../domain/ports';

const MATCH_TTL_MS = 2 * 60 * 60 * 1000;
const ORDERS_TTL_MS = 5 * 60 * 1000;
const QUEUE_ENTRY_TTL_MS = 10 * 60 * 1000;

const stateKey = (matchId: string): string => `match:${matchId}:state`;
const ordersKey = (matchId: string, turn: number): string => `match:${matchId}:orders:${turn}`;
const activeKey = (userId: string): string => `user:${userId}:active_match`;
const ACTIVE_MATCHES = 'matches:active';

/** Supprime la clé seulement si elle vaut encore la valeur attendue (comparaison atomique). */
const DELETE_IF_EQUALS = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

export class RedisLiveMatchStore implements LiveMatchStore {
  constructor(private readonly redis: Redis) {}

  async load(matchId: string): Promise<LiveMatch | null> {
    const raw = await this.redis.get(stateKey(matchId));
    return raw === null ? null : (JSON.parse(raw) as LiveMatch);
  }

  async save(match: LiveMatch): Promise<void> {
    await this.redis
      .multi()
      .set(stateKey(match.id), JSON.stringify(match), 'PX', MATCH_TTL_MS)
      .sadd(ACTIVE_MATCHES, match.id)
      .pexpire(activeKey(match.players.A.userId), MATCH_TTL_MS)
      .pexpire(activeKey(match.players.B.userId), MATCH_TTL_MS)
      .exec();
  }

  async delete(matchId: string): Promise<void> {
    const match = await this.load(matchId);
    const keys = [stateKey(matchId)];
    if (match) keys.push(ordersKey(matchId, match.state.turn));
    await this.redis
      .multi()
      .del(...keys)
      .srem(ACTIVE_MATCHES, matchId)
      .exec();
  }

  listActive(): Promise<string[]> {
    return this.redis.smembers(ACTIVE_MATCHES);
  }

  async submitOrders(matchId: string, turn: number, side: Side, orders: Order[]): Promise<boolean> {
    const key = ordersKey(matchId, turn);
    const [[, created] = []] =
      (await this.redis
        .multi()
        .hsetnx(key, side, JSON.stringify(orders))
        .pexpire(key, ORDERS_TTL_MS)
        .exec()) ?? [];
    return created === 1;
  }

  async orders(matchId: string, turn: number): Promise<Partial<Record<Side, Order[]>>> {
    const raw = await this.redis.hgetall(ordersKey(matchId, turn));
    const out: Partial<Record<Side, Order[]>> = {};
    if (raw.A !== undefined) out.A = JSON.parse(raw.A) as Order[];
    if (raw.B !== undefined) out.B = JSON.parse(raw.B) as Order[];
    return out;
  }

  async clearOrders(matchId: string, turn: number): Promise<void> {
    await this.redis.del(ordersKey(matchId, turn));
  }

  async claimActiveMatch(userId: string, matchId: string): Promise<boolean> {
    return (await this.redis.set(activeKey(userId), matchId, 'PX', MATCH_TTL_MS, 'NX')) === 'OK';
  }

  activeMatch(userId: string): Promise<string | null> {
    return this.redis.get(activeKey(userId));
  }

  async releaseActiveMatch(userId: string, matchId: string): Promise<void> {
    await this.redis.eval(DELETE_IF_EQUALS, 1, activeKey(userId), matchId);
  }
}

const queueKey = (ranked: boolean): string => `mm:queue:${ranked ? 'ranked' : 'casual'}`;
const entryKey = (userId: string): string => `mm:joined:${userId}`;

export class RedisQueueStore implements QueueStore {
  constructor(private readonly redis: Redis) {}

  async add(entry: QueueEntry): Promise<boolean> {
    const created = await this.redis.set(
      entryKey(entry.userId),
      JSON.stringify(entry),
      'PX',
      QUEUE_ENTRY_TTL_MS,
      'NX',
    );
    if (created !== 'OK') return false;
    await this.redis.zadd(queueKey(entry.ranked), entry.elo, entry.userId);
    return true;
  }

  async remove(userId: string): Promise<boolean> {
    const [[, deleted] = []] =
      (await this.redis
        .multi()
        .del(entryKey(userId))
        .zrem(queueKey(true), userId)
        .zrem(queueKey(false), userId)
        .exec()) ?? [];
    return deleted === 1;
  }

  async get(userId: string): Promise<QueueEntry | null> {
    const raw = await this.redis.get(entryKey(userId));
    return raw === null ? null : (JSON.parse(raw) as QueueEntry);
  }

  async entries(): Promise<QueueEntry[]> {
    const ids = [
      ...(await this.redis.zrange(queueKey(true), 0, -1)),
      ...(await this.redis.zrange(queueKey(false), 0, -1)),
    ];
    if (ids.length === 0) return [];
    const raws = await this.redis.mget(ids.map(entryKey));
    const entries: QueueEntry[] = [];
    const expired: string[] = [];
    raws.forEach((raw, i) => {
      if (raw === null) expired.push(ids[i] ?? '');
      else entries.push(JSON.parse(raw) as QueueEntry);
    });
    // Entrée expirée (10 min) : le joueur sort de la file.
    if (expired.length > 0) {
      await this.redis
        .multi()
        .zrem(queueKey(true), ...expired)
        .zrem(queueKey(false), ...expired)
        .exec();
    }
    return entries;
  }
}

export class RedisAttemptLimiter implements AttemptLimiter {
  constructor(private readonly redis: Redis) {}

  async blockedFor(key: string): Promise<number> {
    return Math.max(0, await this.redis.pttl(`${key}:blocked`));
  }

  async recordFailure(
    key: string,
    limit: number,
    windowMs: number,
    blockMs: number,
  ): Promise<void> {
    const [[, count] = []] =
      (await this.redis.multi().incr(key).pexpire(key, windowMs, 'NX').exec()) ?? [];
    if (typeof count === 'number' && count >= limit) {
      await this.redis.multi().set(`${key}:blocked`, '1', 'PX', blockMs).del(key).exec();
    }
  }

  async reset(key: string): Promise<void> {
    await this.redis.del(key);
  }
}
