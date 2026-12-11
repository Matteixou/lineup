/**
 * Couleurs du plateau, alignées sur `styles.css` et sur la direction artistique
 * (docs/design/prompts-gemini.md). La couleur d'équipe est toujours doublée d'une forme :
 * cercle pour vos unités, losange pour l'adversaire (NF09).
 */
export const PALETTE = {
  background: 0x10161f,
  floor: 0x1c2633,
  grid: 0x26334a,
  wall: 0x3a4657,
  wallLight: 0x4d5c72,
  wallShadow: 0x0c121a,
  cover: 0x4f6b5e,
  coverLine: 0x3a5246,
  objective: 0xe8c547,
  mine: 0x5fb0ff,
  enemy: 0xff9f43,
  ink: 0x0b1220,
  light: 0xe6edf3,
  fog: 0x05080d,
  smoke: 0x9aa5b1,
  reveal: 0x7fdbff,
  hpBack: 0x0b1220,
} as const;

/** Taille d'une case en pixels logiques : 12 × 48 = 576. */
export const CELL = 48;
