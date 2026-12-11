import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';

/**
 * Tests de bout en bout : deux navigateurs jouent de vraies parties.
 *
 * Par défaut, Playwright lance la pile lui-même : le front construit, servi par `vite preview` sous
 * sa CSP stricte, relayé vers un vrai serveur de jeu (PostgreSQL et Redis jetables dans Docker).
 *
 * Avec E2E_BASE_URL, les tests visent une pile déjà lancée, par exemple la pile de production en
 * local (`https://localhost:8443`, certificat de l'autorité interne de Caddy) ou la préproduction.
 *
 * Trois moteurs (NF08) : Chromium (Edge installé sur la machine, Chromium de Playwright en CI),
 * Firefox et WebKit, le moteur de Safari. Un seul : `pnpm e2e --project=chromium`.
 */
const serverPort = Number(process.env.E2E_SERVER_PORT ?? 4100);
const webPort = 4173;
const external = process.env.E2E_BASE_URL;
const ci = Boolean(process.env.CI);

const webServer: PlaywrightTestConfig['webServer'] = [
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
];

export default defineConfig({
  testDir: 'e2e',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  reporter: ci ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: external ?? `http://localhost:${webPort}`,
    ignoreHTTPSErrors: Boolean(external),
    locale: 'fr-FR',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        browserName: 'chromium',
        // Edge déjà installé en local : aucun navigateur à télécharger. Autre canal : PLAYWRIGHT_CHANNEL.
        channel: process.env.PLAYWRIGHT_CHANNEL ?? (ci ? undefined : 'msedge'),
      },
    },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: external ? [] : webServer,
});
