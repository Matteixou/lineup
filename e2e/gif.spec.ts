import { mkdir, writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import gifenc from 'gifenc';
import { PNG } from 'pngjs';
import { clickCell, register, uniqueName } from './helpers';

/**
 * Enregistre le GIF du README (docs/media/partie.gif) : l'écran du camp A pendant le combat de
 * combat.spec.ts (capacités, tirs, mises hors de combat, victoire par abandon). Ce n'est pas un
 * test : il ne tourne qu'avec RECORD_GIF=1, sur un seul navigateur.
 *   $env:RECORD_GIF = '1'; pnpm e2e --project=chromium gif.spec.ts
 */
// gifenc est publié en CommonJS sans exports nommés détectables par Node.
const { GIFEncoder, applyPalette, quantize } = gifenc;
const OUTPUT = 'docs/media/partie.gif';
const WIDTH = 1440;
const HEIGHT = 900;
/** 1 : pleine résolution ; 2 : réduit de moitié. */
const SCALE: number = 1;
const FRAME_MS = 140;

test.skip(!process.env.RECORD_GIF, 'enregistrement du GIF : RECORD_GIF=1');

test('GIF du README : un combat vu par le camp A', async ({ browser }) => {
  test.setTimeout(180_000);
  const contexts = await Promise.all(
    [0, 1].map(() => browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } })),
  );
  const [first, second] = await Promise.all(contexts.map((c) => c.newPage()));
  if (!first || !second) throw new Error('pages manquantes');

  await register(first, uniqueName('alice'));
  await register(second, uniqueName('bruno'));
  await first.getByRole('button', { name: 'Partie non classée' }).click();
  await second.getByRole('button', { name: 'Partie non classée' }).click();
  for (const page of [first, second]) {
    await expect(page.getByText('Tour 1 / 30')).toBeVisible({ timeout: 30_000 });
  }
  const firstSide = await first.locator('main[data-side]').getAttribute('data-side');
  const [a, b] = firstSide === 'A' ? [first, second] : [second, first];

  // Images de la zone de jeu du camp A, prises en continu une fois le plateau affiché.
  await expect(a.getByRole('button', { name: 'Valider les ordres' })).toBeEnabled();
  await a.waitForTimeout(500);
  const box = await a.locator('main[data-side]').boundingBox();
  if (!box) throw new Error('zone de jeu introuvable');
  const even = (n: number) => Math.floor(n / SCALE) * SCALE;
  const clip = {
    x: Math.floor(box.x),
    y: Math.floor(box.y),
    width: even(box.width),
    height: even(Math.min(box.height, HEIGHT - box.y)),
  };
  const frames: { png: Buffer; at: number }[] = [];
  const capture = { running: true };
  const recorder = (async () => {
    while (capture.running) {
      const at = Date.now();
      frames.push({ png: await a.screenshot({ clip }), at });
      await a.waitForTimeout(Math.max(0, FRAME_MS - (Date.now() - at)));
    }
  })();

  async function order(page: Page, unitKey: string, modeKey: string, x: number, y: number) {
    await expect(page.getByRole('button', { name: 'Valider les ordres' })).toBeEnabled();
    await page.locator('.board').focus();
    await page.keyboard.press(unitKey);
    await page.keyboard.press(modeKey);
    await clickCell(page, x, y);
    // Laisse voir l'aperçu de l'ordre.
    if (page === a) await page.waitForTimeout(700);
  }
  async function validate(page: Page) {
    await page.getByRole('button', { name: 'Valider les ordres' }).click();
    await expect(page.getByRole('button', { name: 'Ordres validés' })).toBeDisabled();
  }
  async function nextTurn(turn: number) {
    for (const page of [a, b]) {
      await expect(page.getByText(`Tour ${turn} / 30`)).toBeVisible({ timeout: 15_000 });
    }
    await a.waitForTimeout(900);
  }

  await a.waitForTimeout(1200);
  // Tour 1 : sprint et révélation pour A ; sprint et fumigène pour B.
  await order(a, '1', 'c', 4, 7);
  await order(a, '2', 'c', 3, 5);
  await validate(a);
  await order(b, '1', 'c', 8, 10);
  await order(b, '3', 'c', 10, 10);
  await validate(b);
  await nextTurn(2);
  // Tour 2 : les deux Assauts avancent.
  await order(a, '1', 'd', 3, 5);
  await validate(a);
  await order(b, '1', 'd', 8, 9);
  await validate(b);
  await nextTurn(3);
  // Tours 3 à 5 : échanges de tirs, jusqu'à la mise hors de combat des deux Assauts.
  for (const turn of [3, 4, 5]) {
    await order(a, '1', 't', 3, 2);
    await validate(a);
    await order(b, '1', 't', 8, 6);
    await validate(b);
    await nextTurn(turn + 1);
  }
  await a.waitForTimeout(1200);
  // Tour 6 : le camp B abandonne.
  await b.getByRole('button', { name: 'Abandonner' }).click();
  await b
    .getByRole('dialog', { name: 'Abandonner la partie ?' })
    .getByRole('button', { name: 'Abandonner' })
    .click();
  await expect(a.getByRole('heading', { name: 'Victoire' })).toBeVisible();
  await a.waitForTimeout(2500);
  capture.running = false;
  await recorder;
  await Promise.all(contexts.map((c) => c.close()));

  await mkdir('docs/media', { recursive: true });
  await writeFile(OUTPUT, encode(frames, clip.width, clip.height));
  // Quelques images en PNG dans test-results/, pour relire le GIF sans le lire image par image.
  for (const share of [0.3, 0.6, 0.9]) {
    const frame = frames[Math.floor(frames.length * share)];
    if (frame) await writeFile(test.info().outputPath(`gif-${share * 100}.png`), frame.png);
  }
  console.log(`${OUTPUT} : ${frames.length} images`);
});

/**
 * Réduit chaque image si SCALE > 1 (moyenne de SCALE × SCALE pixels), fusionne les images
 * identiques. Une seule palette pour tout le GIF ; d'une image à l'autre, seuls les pixels qui
 * changent sont écrits, les autres sont transparents et laissent voir l'image précédente.
 */
function encode(
  frames: { png: Buffer; at: number }[],
  sourceWidth: number,
  sourceHeight: number,
): Uint8Array {
  const width = sourceWidth / SCALE;
  const height = sourceHeight / SCALE;
  const kept: { rgba: Uint8Array; delay: number }[] = [];
  for (const [i, frame] of frames.entries()) {
    const next = frames[i + 1];
    const delay = next ? next.at - frame.at : 2500;
    const rgba = shrink(PNG.sync.read(frame.png).data, sourceWidth, sourceHeight);
    const last = kept.at(-1);
    if (last && sameImage(last.rgba, rgba)) last.delay += delay;
    else kept.push({ rgba, delay });
  }

  // Palette commune : 255 couleurs tirées d'une douzaine d'images ; la 256e est la transparence.
  const step = Math.max(1, Math.floor(kept.length / 12));
  const sample = kept.filter((_, i) => i % step === 0).map((k) => k.rgba);
  const pool = new Uint8Array(sample.reduce((n, rgba) => n + rgba.length, 0));
  sample.reduce((offset, rgba) => (pool.set(rgba, offset), offset + rgba.length), 0);
  const colors = quantize(pool, 255);
  while (colors.length < 255) colors.push([0, 0, 0]);
  const transparentIndex = 255;
  const palette = [...colors, [255, 0, 255]];

  const gif = GIFEncoder();
  let previous: Uint8Array | null = null;
  for (const { rgba, delay } of kept) {
    const index = applyPalette(rgba, colors);
    if (!previous) {
      gif.writeFrame(index, width, height, { palette, delay });
    } else {
      const changed = index.map((value, i) => (value === previous?.[i] ? transparentIndex : value));
      gif.writeFrame(changed, width, height, {
        delay,
        transparent: true,
        transparentIndex,
        dispose: 1,
      });
    }
    previous = index;
  }
  gif.finish();
  return gif.bytes();
}

function shrink(data: Uint8Array, width: number, height: number): Uint8Array {
  if (SCALE === 1) return data;
  const w = width / SCALE;
  const h = height / SCALE;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let dy = 0; dy < SCALE; dy++) {
          for (let dx = 0; dx < SCALE; dx++) {
            sum += data[((y * SCALE + dy) * width + x * SCALE + dx) * 4 + c] ?? 0;
          }
        }
        out[(y * w + x) * 4 + c] = Math.round(sum / (SCALE * SCALE));
      }
    }
  }
  return out;
}

function sameImage(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}
