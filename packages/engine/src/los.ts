import type { MapIndex } from './map';
import type { Cell } from './types';

/**
 * Tracé de Bresenham de `a` vers `b`, extrémités comprises.
 * Selon le sens, le tracé peut différer quand une case est à égalité entre deux voisines.
 */
export function lineCells(a: Cell, b: Cell): Cell[] {
  const out: Cell[] = [];
  let [x0, y0] = a;
  const [x1, y1] = b;
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    out.push([x0, y0]);
    if (x0 === x1 && y0 === y1) return out;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x0 += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y0 += sy;
    }
  }
}

/**
 * Ligne de vue dégagée : sur le tracé de `a` vers `b` ET sur celui de `b` vers `a`, aucune case
 * intermédiaire (extrémités exclues) n'est un mur ou enfumée. Les unités ne bloquent pas la vue.
 *
 * Exiger les deux tracés rend la règle symétrique (A voit B si et seulement si B voit A) et
 * invariante par la rotation de 180° de la carte (une position et son image tournée se voient de
 * la même façon) : aucun camp n'est avantagé par la façon dont Bresenham départage les égalités.
 */
export function isLineClear(idx: MapIndex, smoke: ReadonlySet<number>, a: Cell, b: Cell): boolean {
  return traceClear(idx, smoke, a, b) && traceClear(idx, smoke, b, a);
}

/** Même tracé que `lineCells`, écrit sans allocation : c'est la boucle la plus chaude du moteur. */
function traceClear(idx: MapIndex, smoke: ReadonlySet<number>, a: Cell, b: Cell): boolean {
  let [x0, y0] = a;
  const [x1, y1] = b;
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  const width = idx.width;
  let err = dx + dy;
  for (let first = true; ; first = false) {
    if (x0 === x1 && y0 === y1) return true;
    if (!first) {
      const k = y0 * width + x0;
      if (idx.walls[k] === 1 || smoke.has(k)) return false;
    }
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x0 += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y0 += sy;
    }
  }
}
