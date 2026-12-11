import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'motdepasse-e2e-solide';

/** Pseudo unique de 3 à 20 caractères alphanumériques. */
export function uniqueName(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`.slice(
    0,
    20,
  );
}

/** Relève les violations de CSP et les erreurs JavaScript de la page. */
export function watchProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    const text = message.text();
    if (/Content Security Policy|Refused to (load|execute|apply|create|connect)/i.test(text)) {
      problems.push(`CSP : ${text}`);
    }
  });
  page.on('pageerror', (error) => {
    problems.push(`erreur JS : ${error.message}`);
  });
  return problems;
}

export async function register(page: Page, username: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Pas encore de compte ? Créer un compte' }).click();
  await page.getByLabel('Pseudo').fill(username);
  await page.getByLabel('E-mail').fill(`${username}@example.test`);
  await page.getByLabel('Mot de passe').fill(PASSWORD);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await expect(page.getByRole('heading', { name: `Bonjour ${username}` })).toBeVisible();
}

/** Clique au centre d'une case, en coordonnées de l'écran du joueur (0 à 11). */
export async function clickCell(page: Page, x: number, y: number): Promise<void> {
  const canvas = page.locator('.board canvas');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('plateau introuvable');
  const scale = box.width / 576;
  await canvas.click({ position: { x: (x * 48 + 24) * scale, y: (y * 48 + 24) * scale } });
}
