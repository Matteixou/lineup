// Extrait de @iconify-json/game-icons les seules icônes utilisées par le jeu, vers
// src/assets/game-icons.ts (les ~4 000 icônes du paquet ne sont pas embarquées).
// Icônes de game-icons.net, licence CC BY 3.0 : le crédit est affiché dans le pied de page.
// Usage : pnpm --filter @lineup/web icons
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const icons = JSON.parse(
  readFileSync(require.resolve('@iconify-json/game-icons/icons.json'), 'utf8'),
);

const NAMES = {
  // Classes et objectif (plateau et interface).
  assault: 'brodie-helmet',
  scout: 'binoculars',
  sentinel: 'watchtower',
  objective: 'flag-objective',
  // Capacités.
  sprint: 'sprint',
  reveal: 'radar-sweep',
  smoke: 'smoke-bomb',
  ability: 'rolling-energy',
  // Ordres.
  move: 'boot-prints',
  shoot: 'targeted',
  hold: 'shield',
  // Interface.
  ranked: 'rank-3',
  casual: 'dice-six-faces-four',
  clock: 'stopwatch',
  eye: 'spyglass',
  trophy: 'laurels-trophy',
  flag: 'black-flag',
  check: 'check-mark',
  skip: 'fast-forward-button',
  logout: 'exit-door',
  trash: 'trash-can',
  arrow: 'plain-arrow',
};

const out = {};
for (const [key, name] of Object.entries(NAMES)) {
  const body = icons.icons[name]?.body;
  if (!body) throw new Error(`icône introuvable : ${name}`);
  const paths = [...body.matchAll(/\sd="([^"]+)"/g)].map((m) => m[1]);
  if (paths.length === 0) throw new Error(`aucun tracé : ${name}`);
  out[key] = paths.join(' ');
}

const lines = Object.entries(out).map(([k, d]) => `  ${k}:\n    '${d}',`);
writeFileSync(
  new URL('../src/assets/game-icons.ts', import.meta.url),
  `// Fichier généré par scripts/game-icons.mjs : ne pas modifier à la main.
// Icônes de game-icons.net (Lorc, Delapouite et contributeurs), licence CC BY 3.0
// (https://creativecommons.org/licenses/by/3.0/). Tracés SVG dans un carré de 512 × 512.

export const GAME_ICONS = {
${lines.join('\n')}
} as const;

export type GameIconName = keyof typeof GAME_ICONS;

/** Côté du carré dans lequel les tracés sont dessinés. */
export const GAME_ICON_SIZE = 512;
`,
);
console.log(`${Object.keys(out).length} icônes écrites`);
