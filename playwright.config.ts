import { defineConfig } from '@playwright/test';

/**
 * Tests de bout en bout (J3) : le front construit, servi par `vite preview` sous sa CSP stricte,
 * relayé vers un vrai serveur de jeu (PostgreSQL et Redis dans Docker).
 *
 * Navigateur : Microsoft Edge installé sur la machine (canal `msedge`), pour ne télécharger aucun
 * navigateur. Autre canal : PLAYWRIGHT_CHANNEL=chrome. Les autres moteurs arrivent au J4.
 */
const serverPort = Number(process.env.E2E_SERVER_PORT ?? 4100);
const webPort = 4173;

export default defineConfig({
  testDir: 'e2e',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${webPort}`,
    channel: process.env.PLAYWRIGHT_CHANNEL ?? 'msedge',
    locale: 'fr-FR',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'pnpm --filter @lineup/server exec tsx scripts/e2e-server.ts',
      url: `http://127.0.0.1:${serverPort}/api/v1/health`,
      env: { E2E_SERVER_PORT: String(serverPort) },
      timeout: 240_000,
      reuseExistingServer: false,
      stdout: 'pipe',
    },
    {
      command: `pnpm --filter @lineup/web build && pnpm --filter @lineup/web exec vite preview --port ${webPort}`,
      url: `http://localhost:${webPort}`,
      env: { LINEUP_SERVER_URL: `http://127.0.0.1:${serverPort}` },
      timeout: 180_000,
      reuseExistingServer: false,
    },
  ],
});
