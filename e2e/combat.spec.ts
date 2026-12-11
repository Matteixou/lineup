import { expect, test, type Page } from '@playwright/test';
import { clickCell, register, uniqueName, watchProblems } from './helpers';

/**
 * Combat joué dans deux navigateurs, en partie classée (F12, F15) : les trois capacités, des tirs
 * qui touchent des deux côtés, le bouton « Passer l'animation » et une fin par abandon.
 *
 * Scénario trouvé avec le moteur sur la carte Carrefour (cases du plateau, [x, y] depuis 0) :
 * - tour 1 : l'Assaut A sprinte en [4, 7] et l'Éclaireur A révèle autour de [3, 5] ;
 *   l'Assaut B sprinte en [3, 1] et la Sentinelle B enfume la zone de coin [1, 1] ;
 * - tour 2 : l'Assaut A va en [3, 5], l'Assaut B en [3, 2] ;
 * - tour 3 : les deux Assauts se tirent dessus : 35 dégâts chacun (aucun n'est à couvert) ;
 * - tour 4 : le camp B abandonne.
 * Le camp B voit le plateau tourné de 180° : la case [x, y] est à l'écran en [11 - x, 11 - y].
 */
test('combat classé : capacités, tirs, animation passée et abandon', async ({ browser }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const [first, second] = await Promise.all(contexts.map((c) => c.newPage()));
  if (!first || !second) throw new Error('pages manquantes');
  const problems = [...watchProblems(first), ...watchProblems(second)];

  await register(first, uniqueName('dora'));
  await register(second, uniqueName('eli'));
  await first.getByRole('button', { name: 'Partie classée' }).click();
  await expect(first.getByText('Recherche d’un adversaire classé…')).toBeVisible();
  await second.getByRole('button', { name: 'Partie classée' }).click();
  for (const page of [first, second]) {
    await expect(page.getByText('Tour 1 / 30')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Classée', { exact: true })).toBeVisible();
  }
  const firstSide = await first.locator('main[data-side]').getAttribute('data-side');
  const [a, b] = firstSide === 'A' ? [first, second] : [second, first];

  /** Choisit une unité (touche 1, 2 ou 3), un mode (d, t ou c), puis clique une case d'écran. */
  async function order(page: Page, unitKey: string, modeKey: string, x: number, y: number) {
    // « Tour 1 / 30 » s'affiche dès l'appariement ; les ordres ne comptent qu'une fois le tour lancé.
    await expect(page.getByRole('button', { name: 'Valider les ordres' })).toBeEnabled();
    await page.locator('.board').focus();
    await page.keyboard.press(unitKey);
    await page.keyboard.press(modeKey);
    await clickCell(page, x, y);
  }
  const log = (page: Page) => page.getByRole('region', { name: 'Journal de la partie' });
  async function validate(page: Page) {
    await page.getByRole('button', { name: 'Valider les ordres' }).click();
    await expect(page.getByRole('button', { name: 'Ordres validés' })).toBeDisabled();
  }

  // Tour 1 : les trois capacités.
  await order(a, '1', 'c', 4, 7);
  await expect(a.getByText('Ordre : Sprint jusqu’en (5, 8)')).toBeVisible();
  await order(a, '2', 'c', 3, 5);
  await expect(a.getByText('Ordre : Révéler autour de (4, 6)')).toBeVisible();
  await validate(a);
  await order(b, '1', 'c', 8, 10);
  await expect(b.getByText('Ordre : Sprint jusqu’en (9, 11)')).toBeVisible();
  await order(b, '3', 'c', 10, 10);
  await expect(b.getByText('Ordre : Fumigène en (11, 11)')).toBeVisible();
  await validate(b);

  // L'animation du tour 1 dure plus d'une seconde : le joueur A la passe.
  await a.getByRole('button', { name: 'Passer l’animation' }).click();
  for (const page of [a, b]) await expect(page.getByText('Tour 2 / 30')).toBeVisible();
  await expect(log(a).getByText('Votre Éclaireur : révélation autour de (4, 6).')).toBeVisible();
  await expect(log(a).getByText(/umigène.* en \(2, 2\)\.$/)).toBeVisible();
  await expect(log(b).getByText('Votre Sentinelle : fumigène en (11, 11).')).toBeVisible();
  await expect(b.getByText('Sprint : dans 2 tour(s)')).toBeVisible();

  // Tour 2 : les deux Assauts avancent.
  await order(a, '1', 'd', 3, 5);
  await expect(a.getByText('Ordre : Se déplacer en (4, 6)')).toBeVisible();
  await validate(a);
  await order(b, '1', 'd', 8, 9);
  await expect(b.getByText('Ordre : Se déplacer en (9, 10)')).toBeVisible();
  await validate(b);
  for (const page of [a, b]) await expect(page.getByText('Tour 3 / 30')).toBeVisible();

  // Tour 3 : échange de tirs.
  await order(a, '1', 't', 3, 2);
  await expect(a.getByText('Ordre : Tirer en (4, 3)')).toBeVisible();
  await validate(a);
  await order(b, '1', 't', 8, 6);
  await expect(b.getByText('Ordre : Tirer en (9, 7)')).toBeVisible();
  await validate(b);
  for (const page of [a, b]) {
    await expect(page.getByText('Tour 4 / 30')).toBeVisible();
    await expect(log(page).getByText('Votre Assaut : −35 PV, reste 65.')).toBeVisible();
    await expect(log(page).getByText('Assaut ennemi : −35 PV, reste 65.')).toBeVisible();
    await expect(page.getByText('65 / 100 PV')).toBeVisible();
  }
  await a.screenshot({ path: test.info().outputPath('combat-tour-4-a.png') });
  await b.screenshot({ path: test.info().outputPath('combat-tour-4-b.png') });

  // Tour 4 : le camp B abandonne, après une confirmation.
  await b.getByRole('button', { name: 'Abandonner' }).click();
  const confirm = b.getByRole('dialog', { name: 'Abandonner la partie ?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Abandonner' }).click();

  await expect(a.getByRole('heading', { name: 'Victoire' })).toBeVisible();
  await expect(b.getByRole('heading', { name: 'Défaite' })).toBeVisible();
  for (const page of [a, b]) {
    await expect(page.getByText('Abandon ou absence de plus de 60 secondes.')).toBeVisible();
  }
  await expect(a.getByText(/^ELO : \+\d+$/)).toBeVisible();
  await expect(b.getByText(/^ELO : [−-]\d+$/)).toBeVisible();

  // Retour à l'accueil : l'ELO affiché a bougé dans le bon sens.
  for (const [page, sign] of [
    [a, 1],
    [b, -1],
  ] as const) {
    await page.getByRole('button', { name: 'Retour à l’accueil' }).click();
    const elo = page.locator('.stats div', { hasText: 'ELO' }).locator('dd');
    await expect(async () => {
      const value = Number(await elo.textContent());
      expect(Math.sign(value - 1000)).toBe(sign);
    }).toPass({ timeout: 10_000 });
    await expect(page.getByText(/Recherche d’un adversaire/)).toHaveCount(0);
  }
  expect(problems).toEqual([]);
  await Promise.all(contexts.map((c) => c.close()));
});
