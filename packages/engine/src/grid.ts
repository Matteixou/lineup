import type { Cell, GameMap } from './types';

/** Voisins en 4 directions, dans un ordre fixe (haut, droite, bas, gauche) pour rester déterministe. */
export const NEIGHBOUR_OFFSETS: readonly Cell[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

export const manhattan = (a: Cell, b: Cell): number =>
  Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

export const sameCell = (a: Cell, b: Cell): boolean => a[0] === b[0] && a[1] === b[1];

/** Tri par ligne puis par colonne. */
export const compareCells = (a: Cell, b: Cell): number => a[1] - b[1] || a[0] - b[0];

export const isCell = (value: unknown): value is Cell =>
  Array.isArray(value) &&
  value.length === 2 &&
  Number.isSafeInteger(value[0]) &&
  Number.isSafeInteger(value[1]);

export const inBounds = (map: Pick<GameMap, 'width' | 'height'>, c: Cell): boolean =>
  c[0] >= 0 && c[1] >= 0 && c[0] < map.width && c[1] < map.height;

export const cellKey = (width: number, c: Cell): number => c[1] * width + c[0];

export const keyToCell = (width: number, key: number): Cell => [
  key % width,
  Math.floor(key / width),
];

export const copyCell = (c: Cell): Cell => [c[0], c[1]];
