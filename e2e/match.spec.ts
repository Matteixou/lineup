import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { clickCell, register, uniqueName, watchProblems } from './helpers';

/**
 * Critère du jalon J3 : deux personnes sur deux navigateurs terminent une partie sans aide.
 * Deux contextes isolés (cookies séparés) jouent une partie non classée complète. L'attaquant
 * conduit son Assaut sur la zone d'objectif de gauche, à la souris puis au clavier, et la tient
 * jusqu'à 10 points ; le défenseur valide sans bouger et recharge sa page en cours de partie.
 */
test('deux joueurs terminent une partie, à la souris et au clavier', async ({ browser }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const [first, second] = await Promise.all(contexts.map((c) => c.newPage()));
  if (!first || !second) throw new Error('pages manquantes');
  const problems = [...watchProblems(first), ...watchProblems(second)];

  const names = [uniqueName('alice'), uniqueName('bob')] as const;
  await register(first, names[0]);
  await register(second, names[1]);

  await first.getByRole('button', { name: 'Partie non classée' }).click();
  await expect(first.getByText('Recherche d’un adversaire…')).toBeVisible();
  await first.screenshot({ path: test.info().outputPath('file-attente.png') });
  await second.getByRole('button', { name: 'Partie non classée' }).click();

  for (const page of [first, second]) {
    await expect(page.getByText(/^Tour 1 \/ 30$/)).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.board canvas')).toBeVisible();
  }
  // Le camp A attaque ; le camp B voit le plateau tourné, donc le même plan à l'écran.
  const firstSide = await first.locator('main[data-side]').getAttribute('data-side');
  const [attacker, defender] = firstSide === 'A' ? [first, second] : [second, first];

  // Accessibilité de l'écran de partie (NF09) : le canevas est doublé par le HTML.
  const axe = await new AxeBuilder({ page: attacker })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations.map((v) => `${v.id} : ${v.help}`)).toEqual([]);

  /** Ordres de l'attaquant, en cases de son écran. */
  const plan: Record<number, (page: Page) => Promise<void>> = {
    1: async (page) => {
      await clickCell(page, 4, 9);
      await expect(page.getByText('Ordre : Se déplacer en (5, 10)')).toBeVisible();
      await page.getByRole('button', { name: 'Valider les ordres' }).click();
    },
    2: async (page) => {
      await page.locator('.board').focus();
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
      await expect(page.getByText('Ordre : Se déplacer en (4, 8)')).toBeVisible();
      // Captures gardées dans test-results/ pour relire le rendu du plateau.
      await page.screenshot({ path: test.info().outputPath('attaquant-tour-2.png') });
      await page.keyboard.press('v');
    },
    3: async (page) => {
      await page.locator('.board').focus();
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
      await page.keyboard.press('v');
    },
  };

  let turn = 1;
  for (; turn <= 30; turn++) {
    await expect(async () => {
      const ended = await attacker.getByRole('dialog').isVisible();
      const hud = await attacker.getByText(/^Tour \d+ \/ 30$/).textContent();
      expect(ended || hud === `Tour ${turn} / 30`).toBe(true);
    }).toPass({ timeout: 20_000 });
    if (await attacker.getByRole('dialog').isVisible()) break;

    if (turn === 4) {
      await defender.screenshot({ path: test.info().outputPath('defenseur-tour-4.png') });
    }
    if (turn === 5) {
      // Reprise après un rechargement de page (F14).
      await defender.reload();
      await expect(defender.getByText('Tour 5 / 30')).toBeVisible();
    }

    for (const page of [attacker, defender]) {
      await expect(page.getByRole('button', { name: 'Valider les ordres' })).toBeEnabled();
    }
    const orders = plan[turn];
    if (orders) await orders(attacker);
    else await attacker.getByRole('button', { name: 'Valider les ordres' }).click();
    await expect(attacker.getByRole('button', { name: 'Ordres validés' })).toBeDisabled();
    await expect(defender.getByText('L’adversaire a validé ses ordres.')).toBeVisible();
    await defender.getByRole('button', { name: 'Valider les ordres' }).click();
  }

  // Zone tenue de la fin du tour 3 à la fin du tour 12 : 10 points.
  expect(turn).toBe(13);
  await expect(attacker.getByRole('heading', { name: 'Victoire' })).toBeVisible();
  await expect(defender.getByRole('heading', { name: 'Défaite' })).toBeVisible();
  await expect(attacker.getByText('Score final : vous 10, adversaire 0')).toBeVisible();
  await expect(attacker.getByText('Partie non classée : ELO inchangé.')).toBeVisible();
  await attacker.screenshot({ path: test.info().outputPath('fin-attaquant.png') });
  await expect(attacker.getByText(/Votre Assaut : déplacement en/).first()).toBeAttached();

  for (const page of [attacker, defender]) {
    await page.getByRole('button', { name: 'Retour à l’accueil' }).click();
    const played = page.locator('.stats div', { hasText: 'Parties' }).locator('dd');
    await expect(played).toHaveText('1');
  }
  expect(problems).toEqual([]);
  await Promise.all(contexts.map((c) => c.close()));
});

test('pages d’accueil accessibles et session gardée en mémoire seulement', async ({
  page,
  browserName,
}) => {
  const problems = watchProblems(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  // Captures pour relire le rendu, sauf sous WebKit : la capture y pose dans la page une feuille de
  // style en ligne que la CSP du jeu bloque, et watchProblems la relèverait.
  const capture = async (name: string) => {
    if (browserName !== 'webkit') await page.screenshot({ path: test.info().outputPath(name) });
  };
  await capture('connexion.png');
  const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
  const auth = await new AxeBuilder({ page }).withTags(tags).analyze();
  expect(auth.violations.map((v) => `${v.id} : ${v.help}`)).toEqual([]);

  const name = uniqueName('carol');
  await register(page, name);
  await capture('accueil.png');
  const lobby = await new AxeBuilder({ page }).withTags(tags).analyze();
  expect(lobby.violations.map((v) => `${v.id} : ${v.help}`)).toEqual([]);

  // Aucun jeton dans le stockage du navigateur ; le cookie de rafraîchissement est httpOnly.
  const storage = await page.evaluate(() => ({
    local: Object.keys(window.localStorage),
    session: Object.keys(window.sessionStorage),
    cookies: document.cookie,
  }));
  expect(storage).toEqual({ local: [], session: [], cookies: '' });
  const cookies = await page.context().cookies();
  expect(cookies.find((c) => c.name === 'lineup_rt')).toMatchObject({
    httpOnly: true,
    sameSite: 'Strict',
    path: '/api/v1/auth',
  });

  // Rechargement : la session revient par le cookie, sans nouvelle connexion.
  await page.reload();
  await expect(page.getByRole('heading', { name: `Bonjour ${name}` })).toBeVisible();

  // Suppression du compte (F04), confirmée en retapant le pseudo.
  await page.getByRole('button', { name: 'Supprimer mon compte' }).click();
  const dialog = page.getByRole('dialog', { name: 'Supprimer le compte ?' });
  await dialog.getByLabel('Tapez votre pseudo pour confirmer').fill('autre');
  await dialog.getByRole('button', { name: 'Supprimer définitivement' }).click();
  await expect(dialog.getByText('Le pseudo saisi ne correspond pas.')).toBeVisible();
  await dialog.getByLabel('Tapez votre pseudo pour confirmer').fill(name);
  await dialog.getByRole('button', { name: 'Supprimer définitivement' }).click();
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();

  await page.getByLabel('E-mail').fill(`${name}@example.test`);
  await page.getByLabel('Mot de passe').fill('motdepasse-e2e-solide');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('alert')).toHaveText('E-mail ou mot de passe incorrect.');

  // Pages légales, liées depuis le pied de page de chaque écran, accessibles.
  for (const [link, title] of [
    ['Mentions légales', 'Mentions légales'],
    ['Confidentialité', 'Politique de confidentialité'],
  ] as const) {
    await page.goto('/');
    await page
      .getByRole('navigation', { name: 'Informations légales' })
      .getByRole('link', { name: link })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    const legal = await new AxeBuilder({ page }).withTags(tags).analyze();
    expect(legal.violations.map((v) => `${v.id} : ${v.help}`)).toEqual([]);
    await page.getByRole('link', { name: 'Retour au jeu' }).click();
    await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  }
  expect(problems).toEqual([]);
});
