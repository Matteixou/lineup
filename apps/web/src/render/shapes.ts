import { Texture, type Graphics } from 'pixi.js';
import { GAME_ICONS, GAME_ICON_SIZE, type GameIconName } from '../assets/game-icons';
import { CELL, PALETTE } from './palette';

/**
 * Symboles de la carte d'état-major : bâtiments hachurés, haies, courbes de niveau, cadres
 * d'unités. Les silhouettes des unités et de l'objectif viennent de game-icons.net (voir
 * `assets/game-icons.ts`) ; le reste suit les conventions des cartes topographiques imprimées.
 */

// --- Icônes ----------------------------------------------------------------------------------

/**
 * Texture blanche d'une icône de game-icons.net, teintée ensuite par le sprite. Elle est
 * rastérisée à la taille d'affichage par `Path2D`, qui suit la règle de remplissage SVG : les
 * évidements de la silhouette (casque, jumelles) restent vides.
 */
export function iconTexture(name: GameIconName, size: number, resolution: number): Texture {
  const px = Math.ceil(size * resolution);
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Texture.WHITE;
  ctx.scale(px / GAME_ICON_SIZE, px / GAME_ICON_SIZE);
  ctx.fillStyle = '#ffffff';
  ctx.fill(new Path2D(GAME_ICONS[name]));
  return Texture.from(canvas);
}

// --- Cadres d'unités -------------------------------------------------------------------------

export const FRAME = {
  /** Cadre ami : rectangle 3:2, comme les symboles militaires. */
  friendW: 36,
  friendH: 24,
  /** Cadre ennemi : losange, demi-diagonale. */
  foeR: 19,
} as const;

export function diamond(g: Graphics, cx: number, cy: number, r: number): Graphics {
  return g.poly([cx, cy - r, cx + r, cy, cx, cy + r, cx - r, cy]);
}

/** Cadre d'une unité, centré en (0, 0) : rectangle pour vos unités, losange pour l'adversaire. */
export function unitFrame(g: Graphics, mine: boolean): void {
  if (mine) {
    const w = FRAME.friendW;
    const h = FRAME.friendH;
    g.rect(-w / 2, -h / 2, w, h)
      .fill(PALETTE.mine)
      .stroke({ width: 2, color: PALETTE.ink });
  } else {
    diamond(g, 0, 0, FRAME.foeR)
      .fill(PALETTE.enemy)
      .stroke({ width: 2, color: PALETTE.ink, join: 'miter' });
  }
}

/** Bas du cadre : la jauge de points de vie se place juste dessous. */
export function frameBottom(mine: boolean): number {
  return mine ? FRAME.friendH / 2 : FRAME.foeR;
}

// --- Terrain ---------------------------------------------------------------------------------

/**
 * Hachures à 45° dans un rectangle. Les traits sont alignés sur une trame commune à tout le
 * plateau (x + y constant) : deux cases voisines hachurées forment une seule surface.
 */
export function hatch(
  g: Graphics,
  px: number,
  py: number,
  w: number,
  h: number,
  spacing: number,
): void {
  const start = Math.ceil((px + py) / spacing) * spacing;
  for (let c = start; c <= px + w + py + h; c += spacing) {
    // Segment de la droite x + y = c dans le rectangle.
    const x1 = Math.max(px, c - (py + h));
    const x2 = Math.min(px + w, c - py);
    if (x2 <= x1) continue;
    g.moveTo(x1, c - x1).lineTo(x2, c - x2);
  }
}

/** Haie : deux rangées de buissons ronds cernés d'encre, symbole des cartes topographiques. */
export function hedge(g: Graphics, px: number, py: number): void {
  const bush = (x: number, y: number, r: number) => {
    g.circle(px + x, py + y, r)
      .fill(PALETTE.hedge)
      .stroke({ width: 1.1, color: PALETTE.ink, alpha: 0.85 });
  };
  for (const x of [9, 19, 29, 39]) bush(x, 29, 5.5);
  for (const x of [14, 24, 34]) bush(x, 20, 5);
}

/**
 * Contour d'un ensemble de cases (arêtes qui ne touchent pas une autre case de l'ensemble),
 * décalé de `inset` vers l'intérieur (négatif : vers l'extérieur). Une arête se prolonge
 * jusqu'au bord de la case voisine : le trait reste continu d'une case à l'autre.
 */
export function outline(
  g: Graphics,
  cells: readonly (readonly [number, number])[],
  inset = 0,
): void {
  const keys = new Set(cells.map(([x, y]) => `${x},${y}`));
  const has = (x: number, y: number) => keys.has(`${x},${y}`);
  for (const [x, y] of cells) {
    const L = x * CELL;
    const R = (x + 1) * CELL;
    const T = y * CELL;
    const B = (y + 1) * CELL;
    const l = L + inset;
    const r = R - inset;
    const t = T + inset;
    const b = B - inset;
    const left = has(x - 1, y) ? L : l;
    const right = has(x + 1, y) ? R : r;
    const top = has(x, y - 1) ? T : t;
    const bottom = has(x, y + 1) ? B : b;
    if (!has(x, y - 1)) g.moveTo(left, t).lineTo(right, t);
    if (!has(x, y + 1)) g.moveTo(left, b).lineTo(right, b);
    if (!has(x - 1, y)) g.moveTo(l, top).lineTo(l, bottom);
    if (!has(x + 1, y)) g.moveTo(r, top).lineTo(r, bottom);
  }
}

/** Générateur pseudo-aléatoire déterministe (mulberry32), amorcé par un texte. */
export function seeded(text: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < text.length; i++) a = Math.imul(a ^ text.charCodeAt(i), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Courbes de niveau d'un relief imaginaire, tracées par « marching squares » sur un champ de
 * hauteur : elles ne se croisent jamais, comme sur une vraie carte. Le relief est symétrique
 * par rotation de 180° (la carte l'est aussi) et ne dépend que de `seed` : il ne bouge pas
 * d'un dessin à l'autre. `index` choisit les courbes maîtresses (une sur cinq) ou les autres.
 */
export function contours(
  g: Graphics,
  width: number,
  height: number,
  seed: string,
  index: boolean,
): void {
  const random = seeded(seed);
  const hills = Array.from({ length: 3 }, () => ({
    x: (0.1 + random() * 0.8) * width,
    y: (0.1 + random() * 0.45) * height,
    s: (0.16 + random() * 0.14) * width,
    a: 0.6 + random() * 0.6,
  }));
  const waves = Array.from({ length: 3 }, () => ({
    fx: (1 + random() * 3) / width,
    fy: (1 + random() * 3) / height,
    p: random() * Math.PI * 2,
  }));
  const raw = (x: number, y: number) => {
    let h = 0;
    for (const hill of hills) {
      const d2 = (x - hill.x) ** 2 + (y - hill.y) ** 2;
      h += hill.a * Math.exp(-d2 / (2 * hill.s * hill.s));
    }
    for (const w of waves) h += 0.08 * Math.sin(x * w.fx * Math.PI * 2 + y * w.fy * 3 + w.p);
    return h;
  };
  const field = (x: number, y: number) => raw(x, y) + raw(width - x, height - y);

  const step = 6;
  const nx = Math.ceil(width / step) + 1;
  const ny = Math.ceil(height / step) + 1;
  const values = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) values[j * nx + i] = field(i * step, j * step);
  }
  const interval = 0.13;
  for (let level = 1; level < 30; level++) {
    if ((level % 5 === 0) !== index) continue;
    const iso = level * interval;
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = values[j * nx + i] as number;
        const b = values[j * nx + i + 1] as number;
        const c = values[(j + 1) * nx + i + 1] as number;
        const d = values[(j + 1) * nx + i] as number;
        const code = (a > iso ? 8 : 0) | (b > iso ? 4 : 0) | (c > iso ? 2 : 0) | (d > iso ? 1 : 0);
        if (code === 0 || code === 15) continue;
        const x0 = i * step;
        const y0 = j * step;
        const lerp = (p: number, q: number) => (iso - p) / (q - p);
        const top: [number, number] = [x0 + step * lerp(a, b), y0];
        const right: [number, number] = [x0 + step, y0 + step * lerp(b, c)];
        const bottom: [number, number] = [x0 + step * lerp(d, c), y0 + step];
        const left: [number, number] = [x0, y0 + step * lerp(a, d)];
        const segment = (p: [number, number], q: [number, number]) => {
          g.moveTo(p[0], p[1]).lineTo(q[0], q[1]);
        };
        switch (code) {
          case 1:
          case 14:
            segment(left, bottom);
            break;
          case 2:
          case 13:
            segment(bottom, right);
            break;
          case 3:
          case 12:
            segment(left, right);
            break;
          case 4:
          case 11:
            segment(top, right);
            break;
          case 6:
          case 9:
            segment(top, bottom);
            break;
          case 7:
          case 8:
            segment(left, top);
            break;
          case 5:
            segment(left, top);
            segment(bottom, right);
            break;
          case 10:
            segment(top, right);
            segment(left, bottom);
            break;
        }
      }
    }
  }
}

/** Grain du papier : quelques points très pâles, toujours aux mêmes endroits. */
export function grain(g: Graphics, width: number, height: number, seed: string): void {
  const random = seeded(`${seed}:grain`);
  for (let k = 0; k < 900; k++) {
    g.circle(random() * width, random() * height, 0.4 + random() * 0.7);
  }
  g.fill({ color: PALETTE.contour, alpha: 0.12 });
}

// --- Tracés ----------------------------------------------------------------------------------

/** Ligne en tirets de (ax, ay) à (bx, by). */
export function dashed(
  g: Graphics,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  dash = 6,
  gap = 5,
): void {
  const length = Math.hypot(bx - ax, by - ay);
  if (length === 0) return;
  const ux = (bx - ax) / length;
  const uy = (by - ay) / length;
  for (let d = 0; d < length; d += dash + gap) {
    const e = Math.min(length, d + dash);
    g.moveTo(ax + ux * d, ay + uy * d).lineTo(ax + ux * e, ay + uy * e);
  }
}

/** Pointe de flèche pleine en (x, y), orientée selon `angle` (radians). */
export function arrowHead(
  g: Graphics,
  x: number,
  y: number,
  angle: number,
  size: number,
): Graphics {
  const back = angle + Math.PI;
  const spread = 0.5;
  return g.poly([
    x,
    y,
    x + Math.cos(back - spread) * size,
    y + Math.sin(back - spread) * size,
    x + Math.cos(back) * size * 0.62,
    y + Math.sin(back) * size * 0.62,
    x + Math.cos(back + spread) * size,
    y + Math.sin(back + spread) * size,
  ]);
}

/** Quatre équerres aux coins d'une case : le curseur du clavier. */
export function brackets(g: Graphics, px: number, py: number, size = CELL, arm = 11): void {
  const a = 2;
  const b = size - 2;
  g.moveTo(px + a, py + a + arm)
    .lineTo(px + a, py + a)
    .lineTo(px + a + arm, py + a)
    .moveTo(px + b - arm, py + a)
    .lineTo(px + b, py + a)
    .lineTo(px + b, py + a + arm)
    .moveTo(px + b, py + b - arm)
    .lineTo(px + b, py + b)
    .lineTo(px + b - arm, py + b)
    .moveTo(px + a + arm, py + b)
    .lineTo(px + a, py + b)
    .lineTo(px + a, py + b - arm);
}

/** Réticule de tir : cercle et quatre traits. */
export function reticle(g: Graphics, x: number, y: number, r: number): void {
  g.circle(x, y, r)
    .moveTo(x - r - 6, y)
    .lineTo(x - r + 5, y)
    .moveTo(x + r - 5, y)
    .lineTo(x + r + 6, y)
    .moveTo(x, y - r - 6)
    .lineTo(x, y - r + 5)
    .moveTo(x, y + r - 5)
    .lineTo(x, y + r + 6);
}

/** Croix en (x, y), de demi-côté `r`. */
export function cross(g: Graphics, x: number, y: number, r: number): Graphics {
  return g
    .moveTo(x - r, y - r)
    .lineTo(x + r, y + r)
    .moveTo(x + r, y - r)
    .lineTo(x - r, y + r);
}

/** Éclat en étoile à quatre branches (départ d'un tir). */
export function star(g: Graphics, cx: number, cy: number, r: number): Graphics {
  const k = r * 0.28;
  return g.poly([
    cx,
    cy - r,
    cx + k,
    cy - k,
    cx + r,
    cy,
    cx + k,
    cy + k,
    cx,
    cy + r,
    cx - k,
    cy + k,
    cx - r,
    cy,
    cx - k,
    cy - k,
  ]);
}
