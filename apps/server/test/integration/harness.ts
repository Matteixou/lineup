/**
 * Serveur complet (Fastify + Socket.IO + Prisma + Redis) démarré sur un port libre, avec des
 * durées courtes. Redis est vidé à chaque démarrage : les tests ne se voient pas entre eux.
 */
import { Writable } from 'node:stream';
import pino from 'pino';
import { Redis } from 'ioredis';
import { inject } from 'vitest';
import { freshCredentials, ScriptClient } from '../../scripts/script-client';
import { createServer, type LineupServer } from '../../src/app';
import { loadConfig, type Config } from '../../src/config';

export interface LogLine {
  level: number;
  msg: string;
  [key: string]: unknown;
}

export interface Harness {
  server: LineupServer;
  url: string;
  logs: LogLine[];
  client(prefix?: string): ScriptClient;
  /** Client inscrit et connecté (HTTP), socket ouvert. */
  player(prefix?: string): Promise<ScriptClient>;
  /** Le même compte qu'un client d'un serveur précédent, reconnecté à celui-ci. */
  rejoin(previous: ScriptClient): Promise<ScriptClient>;
  close(): Promise<void>;
}

let counter = 0;

export const FAST_TIMINGS = { readyMs: 1_500, turnMs: 1_500, graceMs: 1_500 };

/** `keepRedis` : redémarrage sur le Redis d'un serveur précédent, parties en cours comprises. */
export async function startHarness(
  overrides: Partial<Config> = {},
  { keepRedis = false } = {},
): Promise<Harness> {
  if (!keepRedis) {
    const redis = new Redis(inject('redisUrl'));
    await redis.flushdb();
    redis.disconnect();
  }

  const logs: LogLine[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const line of chunk.toString().split('\n'))
        if (line) logs.push(JSON.parse(line) as LogLine);
      done();
    },
  });
  const config: Config = {
    ...loadConfig({ NODE_ENV: 'test' }),
    host: '127.0.0.1',
    port: 0,
    databaseUrl: inject('databaseUrl'),
    redisUrl: inject('redisUrl'),
    timings: FAST_TIMINGS,
    matchmakingTickMs: 50,
    queueStatusMs: 200,
    ...overrides,
  };
  const server = await createServer(config, { logger: pino({ level: 'info' }, sink) });
  const url = await server.listen();
  const clients: ScriptClient[] = [];
  const client = (prefix = 'p'): ScriptClient => {
    const c = new ScriptClient(url, freshCredentials(prefix, `${process.pid}x${++counter}`));
    clients.push(c);
    return c;
  };
  return {
    server,
    url,
    logs,
    client,
    async player(prefix) {
      const c = await client(prefix).signUp();
      await c.connect();
      return c;
    },
    async rejoin(previous) {
      const c = new ScriptClient(url, previous.credentials);
      clients.push(c);
      await c.login();
      await c.connect();
      return c;
    },
    async close() {
      // Comme un arrêt réel (SIGTERM) : c'est le serveur qui ferme les sockets, pas les joueurs.
      await server.close();
      for (const c of clients) c.disconnect();
    },
  };
}

/** Deux joueurs appariés dans une même partie : `a` joue le camp A, `b` le camp B. */
export async function matchedPair(
  h: Harness,
  { ranked = true } = {},
): Promise<{ a: ScriptClient; b: ScriptClient; matchId: string }> {
  const first = await h.player('alice');
  const second = await h.player('bob');
  const joinFirst = await first.emit('queue:join', { ranked });
  const joinSecond = await second.emit('queue:join', { ranked });
  if (!joinFirst.ok || !joinSecond.ok) throw new Error('queue:join refusé');
  const found = await first.waitFor('match:found');
  await second.waitFor('match:found', (m) => m.matchId === found.matchId);
  const [a, b] = found.side === 'A' ? [first, second] : [second, first];
  return { a, b, matchId: found.matchId };
}

/** Deux joueurs prêts, au début du tour 1. */
export async function startedMatch(
  h: Harness,
  options: { ranked?: boolean } = {},
): Promise<{ a: ScriptClient; b: ScriptClient; matchId: string }> {
  const { a, b, matchId } = await matchedPair(h, options);
  await a.emit('match:ready', { matchId });
  await b.emit('match:ready', { matchId });
  await a.waitFor('turn:start', (t) => t.turn === 1);
  await b.waitFor('turn:start', (t) => t.turn === 1);
  return { a, b, matchId };
}
