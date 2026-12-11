/**
 * Configuration lue dans les variables d'environnement (voir `.env.example`), validée au démarrage.
 * Aucun secret n'a de valeur par défaut en production.
 */
import { validateMap, type GameMap } from '@lineup/engine';
import { z } from 'zod';
import carrefour from '../../../maps/carrefour.json' with { type: 'json' };

const DEV_JWT_SECRET = 'dev-only-secret-change-me-dev-only-secret';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const ms = z.coerce.number().int().positive();

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65_535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1).default('postgresql://lineup:lineup@localhost:5433/lineup'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6380'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET doit faire au moins 32 caractères').optional(),
  ACCESS_TOKEN_TTL_S: z.coerce
    .number()
    .int()
    .positive()
    .default(15 * 60),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  COOKIE_SECURE: bool.optional(),
  TRUST_PROXY: bool.default(false),
  RANKED_SAME_IP_ALLOWED: bool.optional(),
  DEMO_PASSWORD: z.string().min(10, 'DEMO_PASSWORD doit faire au moins 10 caractères').optional(),
  READY_MS: ms.default(10_000),
  TURN_MS: ms.default(30_000),
  GRACE_MS: ms.default(60_000),
  MATCHMAKING_TICK_MS: ms.default(1_000),
  QUEUE_STATUS_MS: ms.default(5_000),
});

export interface Config {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: string;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  accessTokenTtlS: number;
  refreshTokenTtlMs: number;
  corsOrigin: string;
  /** Attribut Secure du cookie de rafraîchissement : obligatoire en production (HTTPS). */
  cookieSecure: boolean;
  /** Lire l'IP du client dans X-Forwarded-For (derrière Caddy). */
  trustProxy: boolean;
  /** Parties classées entre comptes de même IP : interdites en production (anti multi-comptes). */
  rankedSameIpAllowed: boolean;
  /** Mot de passe public des deux comptes de démo ; sans lui, ils ne sont pas créés. */
  demoPassword: string | null;
  timings: { readyMs: number; turnMs: number; graceMs: number };
  matchmakingTickMs: number;
  queueStatusMs: number;
  map: GameMap;
}

/** Carte du MVP, validée au démarrage plutôt qu'à la première partie. */
function loadMap(): GameMap {
  const map = carrefour as unknown as GameMap;
  const errors = validateMap(map);
  if (errors.length > 0) throw new Error(`Carte invalide :\n${errors.join('\n')}`);
  return map;
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  // Une variable vide (« JWT_SECRET= » dans un .env copié de l'exemple) vaut une variable absente.
  const defined = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  const parsed = Env.safeParse(defined);
  if (!parsed.success) {
    throw new Error(`Configuration invalide :\n${z.prettifyError(parsed.error)}`);
  }
  const env = parsed.data;
  const production = env.NODE_ENV === 'production';
  if (production && !env.JWT_SECRET) throw new Error('JWT_SECRET est obligatoire en production.');
  return {
    env: env.NODE_ENV,
    host: env.HOST,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    jwtSecret: env.JWT_SECRET ?? DEV_JWT_SECRET,
    accessTokenTtlS: env.ACCESS_TOKEN_TTL_S,
    refreshTokenTtlMs: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    corsOrigin: env.CORS_ORIGIN,
    cookieSecure: env.COOKIE_SECURE ?? production,
    trustProxy: env.TRUST_PROXY,
    rankedSameIpAllowed: env.RANKED_SAME_IP_ALLOWED ?? !production,
    demoPassword: env.DEMO_PASSWORD ?? null,
    timings: { readyMs: env.READY_MS, turnMs: env.TURN_MS, graceMs: env.GRACE_MS },
    matchmakingTickMs: env.MATCHMAKING_TICK_MS,
    queueStatusMs: env.QUEUE_STATUS_MS,
    map: loadMap(),
  };
}
