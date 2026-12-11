/**
 * Couleurs du plateau, dessiné comme une carte d'état-major imprimée : papier crème, encre
 * sépia, courbes de niveau brunes. Les couleurs d'équipe sont celles de l'interface (--mine,
 * --enemy dans `styles.css`) et restent doublées d'une forme, comme les symboles militaires :
 * cadre rectangulaire pour vos unités, losange pour l'adversaire (NF09).
 *
 * Sur le papier, les couleurs d'équipe claires ne servent qu'en remplissage cerné d'encre ; les
 * traits fins (trajets, bords de zone) prennent la variante foncée (`mineInk`, `enemyInk`), qui
 * garde un contraste d'au moins 4,5:1 sur le papier.
 */
export const PALETTE = {
  paper: 0xeee5cf,
  paperShade: 0xddd0b0,
  ink: 0x2b2a26,
  contour: 0x9a6a3a,
  building: 0x9c927c,
  hedge: 0x7d8c4a,
  objective: 0x8a5a0e,
  mine: 0x5fb0ff,
  mineInk: 0x1f5fa8,
  enemy: 0xff9f43,
  enemyInk: 0xa84a0c,
  cursor: 0xc0392b,
  smoke: 0xd9d2c3,
  reveal: 0x15706f,
  hpHigh: 0x3e7d3a,
  hpMid: 0xb7791f,
  hpLow: 0xb3261e,
  shot: 0xb3261e,
  muzzle: 0xe8742c,
  down: 0xa39d90,
} as const;

/** Taille d'une case en pixels logiques : 12 × 48 = 576. */
export const CELL = 48;

/** Polices de l'interface (auto-hébergées, voir `main.tsx`), attendues avant le premier dessin. */
export const FONT_LABEL = '"Barlow Condensed", "Arial Narrow", sans-serif';
export const FONT_MONO = '"IBM Plex Mono", ui-monospace, monospace';
