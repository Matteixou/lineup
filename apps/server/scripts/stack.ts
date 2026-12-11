/**
 * PostgreSQL 17 et Redis 7 jetables (Testcontainers), migrations Prisma appliquées.
 * Sert aux tests d'intégration et à `pnpm console --embedded`.
 */
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';

const serverRoot = fileURLToPath(new URL('..', import.meta.url));

export interface Stack {
  databaseUrl: string;
  redisUrl: string;
  stop(): Promise<void>;
}

export async function startStack(): Promise<Stack> {
  const [pg, redis] = await Promise.all([
    new PostgreSqlContainer('postgres:17-alpine').start(),
    new RedisContainer('redis:7-alpine').start(),
  ]);
  const databaseUrl = pg.getConnectionUri();
  execSync('pnpm exec prisma migrate deploy', {
    cwd: serverRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  });
  return {
    databaseUrl,
    redisUrl: redis.getConnectionUrl(),
    async stop() {
      await Promise.all([pg.stop(), redis.stop()]);
    },
  };
}
