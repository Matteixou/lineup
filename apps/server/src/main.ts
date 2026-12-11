/** Point d'entrée : `pnpm dev` (avec rechargement) ou `pnpm start`. */
import { createServer } from './app';
import { loadConfig } from './config';

const server = await createServer(loadConfig());
const url = await server.listen();
server.logger.info({ url, env: server.config.env }, 'serveur Lineup démarré');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.logger.info({ signal }, 'arrêt du serveur');
    server.close().then(
      () => process.exit(0),
      (error: unknown) => {
        server.logger.error({ err: error }, 'arrêt en erreur');
        process.exit(1);
      },
    );
  });
}
