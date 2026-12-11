/**
 * NF04 : le JavaScript chargé au premier affichage pèse moins de 300 Ko gzip. On lit dist/index.html
 * (script d'entrée et modulepreload), on compresse chaque fichier, et on échoue au-delà du budget.
 * Le plateau PixiJS, chargé à part à l'entrée en partie, est affiché pour information.
 */
import { readFile, readdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const BUDGET_KB = 300;
const dist = new URL('../dist/', import.meta.url);
const html = await readFile(new URL('index.html', dist), 'utf8');
const initial = [
  ...html.matchAll(/<script[^>]+src="\/([^"]+\.js)"/g),
  ...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="\/([^"]+\.js)"/g),
].map((match) => match[1]);
const css = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+\.css)"/g)].map(
  (match) => match[1],
);

const gzipKb = async (file) =>
  gzipSync(await readFile(new URL(file, dist)), { level: 9 }).length / 1024;
const sum = async (files) => (await Promise.all(files.map(gzipKb))).reduce((a, b) => a + b, 0);

const js = await sum([...new Set(initial)]);
const styles = await sum(css);
const all = (await readdir(new URL('assets/', dist))).filter((f) => f.endsWith('.js'));
const lazy = await sum(all.map((f) => `assets/${f}`).filter((f) => !initial.includes(f)));

console.log(`JS initial : ${js.toFixed(1)} Ko gzip (budget ${BUDGET_KB} Ko)`);
console.log(
  `CSS : ${styles.toFixed(1)} Ko gzip ; JS chargé à la demande (plateau et ses dépendances) : ${lazy.toFixed(1)} Ko gzip`,
);
if (initial.length === 0) {
  console.error('aucun script trouvé dans dist/index.html');
  process.exit(1);
}
if (js > BUDGET_KB) {
  console.error(`budget NF04 dépassé de ${(js - BUDGET_KB).toFixed(1)} Ko`);
  process.exit(1);
}
