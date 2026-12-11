import { defineConfig } from 'vitest/config';

/**
 * Deux projets :
 * - `unit` : domaine (matchmaking, cycle de partie, auth, ELO) avec des ports en mémoire, sans Docker ;
 * - `integration` : vraie base PostgreSQL et vrai Redis démarrés par Testcontainers.
 *   Les fichiers partagent les conteneurs, donc ils tournent l'un après l'autre.
 */
export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['test/unit/**/*.spec.ts'] },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/integration/**/*.spec.ts'],
          globalSetup: ['test/integration/global-setup.ts'],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 180_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated/**', 'src/main.ts'],
      reporter: ['text', 'json-summary', 'html'],
    },
  },
});
