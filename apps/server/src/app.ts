/**
 * Racine de composition : assemble le domaine et ses adaptateurs (Prisma, Redis, Fastify,
 * Socket.IO). Un seul process Node.js sert l'API REST et le temps réel.
 */
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import pino, { type Logger as PinoLogger } from 'pino';
import type { LineupIo } from './adapters/socket/gateway';
import {
  createPrisma,
  PrismaMatchRepository,
  PrismaRefreshTokenRepository,
  PrismaUserRepository,
} from './adapters/prisma/repositories';
import { buildHttpApp } from './adapters/http/http-app';
import { RedisAttemptLimiter, RedisLiveMatchStore, RedisQueueStore } from './adapters/redis/stores';
import { attachGateway, createSocketServer, SocketNotifier } from './adapters/socket/gateway';
import { PrometheusMetrics } from './adapters/system/metrics';
import { JwtAccessTokens, argon2Hasher } from './adapters/system/security';
import { KeyedMutex, TimerScheduler, nodeCrypto, systemClock } from './adapters/system/system';
import type { Config } from './config';
import { AccountService } from './domain/account';
import { AuthService } from './domain/auth';
import { DEMO_ACCOUNTS, ensureDemoAccounts } from './domain/demo';
import { MatchService } from './domain/match-service';
import { Matchmaker } from './domain/matchmaking';
import type { Clock, PasswordHasher } from './domain/ports';
import type { PrismaClient } from './generated/prisma/client';

/** Journaux JSON (NF11), sans mot de passe, jeton ni cookie. */
export function createLogger(level: string): PinoLogger {
  return pino({
    level,
    base: { service: 'lineup-server' },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.token',
        '*.accessToken',
        '*.refreshToken',
      ],
      censor: '[masqué]',
    },
  });
}

export interface ServerOverrides {
  logger?: PinoLogger;
  clock?: Clock;
  /** Hachage plus rapide pour les tests qui créent beaucoup de comptes. */
  hasher?: PasswordHasher;
}

export interface LineupServer {
  config: Config;
  logger: PinoLogger;
  http: FastifyInstance;
  io: LineupIo;
  prisma: PrismaClient;
  redis: Redis;
  matches: MatchService;
  matchmaker: Matchmaker;
  scheduler: TimerScheduler;
  /** Démarre l'écoute, reprend les parties en cours, lance l'appariement ; renvoie l'URL. */
  listen(): Promise<string>;
  close(): Promise<void>;
}

export async function createServer(
  config: Config,
  overrides: ServerOverrides = {},
): Promise<LineupServer> {
  const logger = overrides.logger ?? createLogger(config.logLevel);
  const clock = overrides.clock ?? systemClock;
  const prisma = createPrisma(config.databaseUrl);
  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2 });
  const scheduler = new TimerScheduler(logger);
  const locks = new KeyedMutex();
  const notifier = new SocketNotifier();

  const users = new PrismaUserRepository(prisma);
  const live = new RedisLiveMatchStore(redis);
  // Le serveur Socket.IO n'existe qu'après Fastify : la jauge le lit au moment de la collecte.
  let io: LineupIo | null = null;
  const metrics = new PrometheusMetrics({
    activeMatches: async () => (await live.listActive()).length,
    connectedSockets: () => io?.engine.clientsCount ?? 0,
  });

  const matches = new MatchService({
    live,
    matches: new PrismaMatchRepository(prisma),
    clock,
    scheduler,
    locks,
    crypto: nodeCrypto,
    notifier,
    logger,
    map: config.map,
    timings: config.timings,
    metrics,
  });
  const matchmaker = new Matchmaker({
    queue: new RedisQueueStore(redis),
    live,
    users,
    clock,
    locks,
    notifier,
    logger,
    startMatch: (first, second) => matches.start(first, second),
    options: {
      allowSameIpRanked: config.rankedSameIpAllowed,
      statusEveryMs: config.queueStatusMs,
    },
  });
  const auth = new AuthService({
    users,
    tokens: new PrismaRefreshTokenRepository(prisma),
    hasher: overrides.hasher ?? argon2Hasher,
    accessTokens: new JwtAccessTokens(config.jwtSecret, config.accessTokenTtlS),
    limiter: new RedisAttemptLimiter(redis),
    crypto: nodeCrypto,
    clock,
    logger,
    refreshTtlMs: config.refreshTokenTtlMs,
  });
  const account = new AccountService({ users, matchmaker, matches, clock, logger });

  const http = await buildHttpApp({
    logger,
    auth,
    account,
    newRequestId: () => nodeCrypto.uuid(),
    metrics,
    demo: config.demoPassword
      ? {
          accounts: DEMO_ACCOUNTS.map(({ username, email }) => ({ username, email })),
          password: config.demoPassword,
        }
      : null,
    health: async () => {
      const [database, cache] = await Promise.allSettled([
        prisma.$queryRaw`SELECT 1`,
        redis.ping(),
      ]);
      return { database: database.status === 'fulfilled', redis: cache.status === 'fulfilled' };
    },
    options: {
      corsOrigin: config.corsOrigin,
      cookieSecure: config.cookieSecure,
      trustProxy: config.trustProxy,
    },
  });
  const socketServer = createSocketServer(http.server, config.corsOrigin);
  io = socketServer;
  let ticker: NodeJS.Timeout | null = null;
  let shuttingDown = false;
  attachGateway({
    io: socketServer,
    notifier,
    auth,
    matchmaker,
    matches,
    logger,
    trustProxy: config.trustProxy,
    isShuttingDown: () => shuttingDown,
  });

  return {
    config,
    logger,
    http,
    io: socketServer,
    prisma,
    redis,
    matches,
    matchmaker,
    scheduler,
    async listen() {
      const url = await http.listen({ host: config.host, port: config.port });
      if (config.demoPassword) {
        await ensureDemoAccounts({ auth, users, password: config.demoPassword, logger });
      }
      const dequeued = await matchmaker.reset();
      const recovered = await matches.recover();
      if (recovered > 0 || dequeued > 0) {
        logger.info({ recovered, dequeued }, 'parties en cours reprises, file vidée');
      }
      ticker = setInterval(() => {
        matchmaker.tick().catch((error: unknown) => {
          logger.error({ err: error }, "échec d'un passage d'appariement");
        });
      }, config.matchmakingTickMs);
      return url;
    },
    async close() {
      shuttingDown = true;
      if (ticker) clearInterval(ticker);
      scheduler.stop();
      socketServer.disconnectSockets(true);
      await new Promise<void>((resolve) => {
        void socketServer.close(() => {
          resolve();
        });
      });
      await http.close();
      await prisma.$disconnect();
      redis.disconnect();
    },
  };
}
