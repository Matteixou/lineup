import { AxeBuilder } from '@axe-core/playwright';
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
 * - tours 3 à 5 : les deux Assauts se tirent dessus : 35 dégâts par tir (aucun n'est à couvert),
 *   donc 65, 30, puis 0 PV : ils sont mis hors de combat ensemble au tour 5 ;
 * - tour 6 : le camp B abandonne.
 * Le camp B voit le plateau tourné de 180° : la case [x, y] est à l'écran en [11 - x, 11 - y].
 *
 * L'animation d'un tour dure à peine une seconde : sur un runner de CI chargé, elle pouvait finir
 * avant que le test clique sur « Passer l'animation ». Les pages ont donc une horloge simulée
 * (Playwright) ; celle du camp A est figée pendant la résolution des tours qui l'exigent.
 */
test('combat classé : capacités, tirs, animation passée et abandon', async ({ browser }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const [first, second] = await Promise.all(contexts.map((c) => c.newPage()));
  if (!first || !second) throw new Error('pages manquantes');
  const problems = [...watchProblems(first), ...watchProblems(second)];
  // Avant toute navigation : le camp de chaque page n'est connu qu'après l'appariement.
  for (const page of [first, second]) await page.clock.install();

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
  const skip = (page: Page) => page.getByRole('button', { name: 'Passer l’animation' });
  /**
   * Fige le temps de la page (minuteries et images) jusqu'à `clock.resume()` : l'animation du tour
   * qui se résout ensuite reste à son début, aussi lent que soit le runner.
   */
  async function freeze(page: Page) {
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 1000);
  }
  // Délai court pour ce qui doit se produire alors que le temps de la page est figé : si une
  // hypothèse ne tient pas, l'échec arrive en quelques secondes plutôt qu'au bout du test.
  const FROZEN = { timeout: 15_000 };
  const shot = (name: string) => test.info().outputPath(`${name}.png`);
  /** Échange de tirs entre les deux Assauts, avec une image prise pendant l'animation. */
  async function exchange(turn: number, capture: string) {
    await order(a, '1', 't', 3, 2);
    await expect(a.getByText('Ordre : Tirer en (4, 3)')).toBeVisible();
    await validate(a, turn);
    await order(b, '1', 't', 8, 6);
    await expect(b.getByText('Ordre : Tirer en (9, 7)')).toBeVisible();
    await freeze(a);
    await validate(b, turn);
    await expect(skip(a)).toBeVisible(FROZEN);
    // 300 ms d'animation exactement : l'image montre toujours le même instant du tir.
    await a.clock.runFor(300);
    await a.screenshot({ path: shot(capture) });
    await a.clock.resume();
  }
  /**
   * Valide les ordres du tour `turn`. Si la minuterie du serveur avait déjà clos ce tour, le
   * bouton se réactiverait au tour suivant et le clic validerait celui-là sans que rien ne le
   * signale : le tour affiché et le bouton actif sont donc vérifiés juste avant le clic.
   */
  async function validate(page: Page, turn: number) {
    await expect(page.getByText(`Tour ${turn} / 30`)).toBeVisible();
    const button = page.getByRole('button', { name: 'Valider les ordres' });
    expect(await button.isEnabled(), `ordres du tour ${turn} encore modifiables`).toBe(true);
    await button.click();
    await expect(page.getByRole('button', { name: 'Ordres validés' })).toBeDisabled();
  }

  // Tour 1 : les trois capacités.
  await order(a, '1', 'c', 4, 7);
  await expect(a.getByText('Ordre : Sprint jusqu’en (5, 8)')).toBeVisible();
  await order(a, '2', 'c', 3, 5);
  await expect(a.getByText('Ordre : Révéler autour de (4, 6)')).toBeVisible();
  await validate(a, 1);
  await order(b, '1', 'c', 8, 10);
  await expect(b.getByText('Ordre : Sprint jusqu’en (9, 11)')).toBeVisible();
  await order(b, '3', 'c', 10, 10);
  await expect(b.getByText('Ordre : Fumigène en (11, 11)')).toBeVisible();
  await freeze(a);
  await validate(b, 1);

  // L'animation du tour 1 est figée à son début : le joueur A la passe.
  await skip(a).click(FROZEN);
  await expect(skip(a)).toBeHidden(FROZEN);
  await expect(a.getByText('Tour 2 / 30')).toBeVisible(FROZEN);
  await a.clock.resume();
  for (const page of [a, b]) await expect(page.getByText('Tour 2 / 30')).toBeVisible();
  await expect(log(a).getByText('Votre Éclaireur : révélation autour de (4, 6).')).toBeVisible();
  await expect(log(a).getByText(/umigène.* en \(2, 2\)\.$/)).toBeVisible();
  await expect(log(b).getByText('Votre Sentinelle : fumigène en (11, 11).')).toBeVisible();
  await expect(b.getByText('Sprint : dans 2 tour(s)')).toBeVisible();

  // Tour 2 : les deux Assauts avancent.
  await order(a, '1', 'd', 3, 5);
  await expect(a.getByText('Ordre : Se déplacer en (4, 6)')).toBeVisible();
  await validate(a, 2);
  await order(b, '1', 'd', 8, 9);
  await expect(b.getByText('Ordre : Se déplacer en (9, 10)')).toBeVisible();
  await validate(b, 2);
  for (const page of [a, b]) await expect(page.getByText('Tour 3 / 30')).toBeVisible();

  // Tour 3 : échange de tirs.
  await exchange(3, 'combat-tir-en-cours-a');
  for (const page of [a, b]) {
    await expect(page.getByText('Tour 4 / 30')).toBeVisible();
    await expect(log(page).getByText('Votre Assaut : −35 PV, reste 65.')).toBeVisible();
    await expect(log(page).getByText('Assaut ennemi : −35 PV, reste 65.')).toBeVisible();
    await expect(page.getByText('65 / 100 PV')).toBeVisible();
  }
  await a.screenshot({ path: shot('combat-tour-4-a') });
  await b.screenshot({ path: shot('combat-tour-4-b') });

  // Tours 4 et 5 : deux échanges de plus ; les deux Assauts tombent ensemble.
  await exchange(4, 'combat-tour-4-tir-en-cours-a');
  for (const page of [a, b]) await expect(page.getByText('Tour 5 / 30')).toBeVisible();
  await exchange(5, 'combat-mort-en-cours-a');
  for (const page of [a, b]) {
    await expect(page.getByText('Tour 6 / 30')).toBeVisible();
    await expect(log(page).getByText('Hors de combat : Votre Assaut.')).toBeVisible();
    await expect(log(page).getByText('Hors de combat : Assaut ennemi.')).toBeVisible();
    const units = page.getByRole('region', { name: 'Vos unités' });
    await expect(units.getByText('Hors de combat', { exact: true })).toBeVisible();
    await expect(units.getByRole('button', { name: 'Assaut' })).toBeDisabled();
  }
  await a.screenshot({ path: shot('combat-tour-6-a') });
  await b.screenshot({ path: shot('combat-tour-6-b') });
  // Écran d'ordinateur portable bas, puis écran étroit.
  await a.setViewportSize({ width: 1366, height: 650 });
  await a.screenshot({ path: shot('combat-tour-6-a-1366x650') });
  // Sur cet écran bas, la colonne de droite tient à côté du plateau et la première ligne du
  // journal (le dernier tour) reste lisible sans défiler.
  const layout = await a.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    const frame = box('.board-frame');
    const side = box('.side-column');
    const list = box('.log-turns');
    const line = box('.log-turns > li:first-child ul > li:first-child');
    if (!frame || !side || !list || !line) return null;
    return { sideFits: side.bottom <= frame.bottom + 1, lineVisible: line.bottom <= list.bottom };
  });
  expect(layout).toEqual({ sideFits: true, lineVisible: true });
  await b.setViewportSize({ width: 860, height: 1000 });
  await b.screenshot({ path: shot('combat-tour-6-b-860'), fullPage: true });

  // Écran de partie pendant la saisie des ordres : accessible aux deux tailles d'écran.
  for (const page of [a, b]) {
    const scan = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(scan.violations.map((v) => `${v.id} : ${v.help}`)).toEqual([]);
  }

  // Un ordre impossible s'affiche sur le plateau, sans bloquer les clics sur les cases dessous.
  await a.locator('.board').focus();
  await a.keyboard.press('2');
  await a.keyboard.press('d');
  await clickCell(a, 11, 0);
  const toast = a.locator('.board-toast');
  await expect(toast).toHaveText(/^Impossible ici : /);
  const clickReachesBoard = await toast.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit instanceof HTMLCanvasElement;
  });
  expect(clickReachesBoard).toBe(true);
  await a.screenshot({ path: shot('ordre-impossible-a') });

  // Tour 6 : le camp B abandonne, après une confirmation.
  await b.getByRole('button', { name: 'Abandonner' }).click();
  const confirm = b.getByRole('dialog', { name: 'Abandonner la partie ?' });
  await expect(confirm).toBeVisible();
  await b.screenshot({ path: shot('abandon-confirmation-b') });
  await confirm.getByRole('button', { name: 'Abandonner' }).click();

  await expect(a.getByRole('heading', { name: 'Victoire' })).toBeVisible();
  await expect(b.getByRole('heading', { name: 'Défaite' })).toBeVisible();
  for (const page of [a, b]) {
    await expect(page.getByText('Abandon ou absence de plus de 60 secondes.')).toBeVisible();
  }
  await expect(a.getByText(/^ELO : \+\d+$/)).toBeVisible();
  await expect(b.getByText(/^ELO : [−-]\d+$/)).toBeVisible();
  await a.screenshot({ path: shot('fin-victoire-a') });
  await b.screenshot({ path: shot('fin-defaite-b') });
  const axe = await new AxeBuilder({ page: a })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations.map((v) => `${v.id} : ${v.help}`)).toEqual([]);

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
