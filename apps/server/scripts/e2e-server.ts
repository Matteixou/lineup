/**
 * Serveur des tests de bout en bout (e2e/) : PostgreSQL et Redis jetables (Docker), migrations
 * appliquées, serveur de jeu sur le port E2E_SERVER_PORT (4100 par défaut). Arrêté par Playwright.
 */
import { createServer } from '../src/app';
import { loadConfig } from '../src/config';
import { startStack } from './stack';

const port = Number(process.env.E2E_SERVER_PORT ?? 4100);

const stack = await startStack();
const server = await createServer({
  // Tours de 2 minutes au lieu de 30 s : sur un runner de CI lent, la minuterie pouvait clore un
  // tour entre deux actions d'un test, qui validait alors le tour suivant. Aucun test de bout en
  // bout ne porte sur la minuterie (couverte par les tests d'intégration du serveur).
  ...loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'warn', TURN_MS: '120000' }),
  host: '127.0.0.1',
  port,
  databaseUrl: stack.databaseUrl,
  redisUrl: stack.redisUrl,
});
const url = await server.listen();
process.stdout.write(`serveur de test prêt sur ${url}\n`);

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await server.close();
  await stack.stop();
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
