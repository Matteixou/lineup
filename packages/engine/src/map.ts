import { cellKey, inBounds, isCell } from './grid';
import { SIDES, UNIT_CLASSES, type Cell, type GameMap, type Side, type UnitClass } from './types';

/** Index précalculé d'une carte, mis en cache par objet carte (les cartes sont immuables). */
export interface MapIndex {
  width: number;
  height: number;
  walls: Uint8Array;
  cover: Uint8Array;
}

const cache = new WeakMap<GameMap, MapIndex>();

export function indexMap(map: GameMap): MapIndex {
  const cached = cache.get(map);
  if (cached) return cached;
  const size = map.width * map.height;
  const walls = new Uint8Array(size);
  const cover = new Uint8Array(size);
  for (let y = 0; y < map.height; y++) {
    const row = map.tiles[y] ?? '';
    for (let x = 0; x < map.width; x++) {
      const ch = row.charAt(x);
      if (ch === '#') walls[y * map.width + x] = 1;
      else if (ch === '+') cover[y * map.width + x] = 1;
    }
  }
  const index: MapIndex = { width: map.width, height: map.height, walls, cover };
  cache.set(map, index);
  return index;
}

export const isWall = (idx: MapIndex, c: Cell): boolean => idx.walls[cellKey(idx.width, c)] === 1;
export const isCover = (idx: MapIndex, c: Cell): boolean => idx.cover[cellKey(idx.width, c)] === 1;

/** Contrôle la cohérence d'une carte. Renvoie la liste des erreurs (vide si la carte est valide). */
export function validateMap(map: GameMap): string[] {
  const errors: string[] = [];
  if (
    !Number.isInteger(map.width) ||
    !Number.isInteger(map.height) ||
    map.width < 2 ||
    map.height < 2
  ) {
    return ['dimensions invalides'];
  }
  if (map.tiles.length !== map.height)
    errors.push(`attendu ${map.height} lignes, reçu ${map.tiles.length}`);
  map.tiles.forEach((row, y) => {
    if (row.length !== map.width)
      errors.push(`ligne ${y} : attendu ${map.width} cases, reçu ${row.length}`);
    if (!/^[.#+]*$/.test(row)) errors.push(`ligne ${y} : caractère inconnu`);
  });
  if (errors.length > 0) return errors;

  const idx = indexMap(map);
  const free = (c: unknown, label: string): void => {
    if (!isCell(c) || !inBounds(map, c)) errors.push(`${label} hors de la carte`);
    else if (isWall(idx, c)) errors.push(`${label} sur un mur`);
  };

  const zoneIds = new Set<string>();
  for (const zone of map.objectives) {
    if (zoneIds.has(zone.id)) errors.push(`zone ${zone.id} en double`);
    zoneIds.add(zone.id);
    if (zone.cells.length === 0) errors.push(`zone ${zone.id} vide`);
    zone.cells.forEach((c, i) => {
      free(c, `zone ${zone.id} case ${i}`);
    });
  }

  // La carte vient d'un fichier JSON : on ne se fie pas à son type pour les départs.
  const spawns = map.spawns as Partial<Record<Side, Partial<Record<UnitClass, Cell>>>>;
  const spawnKeys = new Set<number>();
  for (const side of SIDES) {
    for (const cls of UNIT_CLASSES) {
      const spawn = spawns[side]?.[cls];
      free(spawn, `départ ${side}-${cls}`);
      if (isCell(spawn) && inBounds(map, spawn)) {
        const k = cellKey(map.width, spawn);
        if (spawnKeys.has(k)) errors.push(`départ ${side}-${cls} sur une case déjà prise`);
        spawnKeys.add(k);
      }
    }
  }
  return errors;
}

/** Vrai si la carte est identique après une rotation de 180° (cases, zones et départs). */
export function isPointSymmetric(map: GameMap): boolean {
  const rot = (c: Cell): Cell => [map.width - 1 - c[0], map.height - 1 - c[1]];
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const [rx, ry] = rot([x, y]);
      if (map.tiles[y]?.charAt(x) !== map.tiles[ry]?.charAt(rx)) return false;
    }
  }
  const zoneKey = (cells: readonly Cell[]): string =>
    cells
      .map((c) => cellKey(map.width, c))
      .sort((a, b) => a - b)
      .join(',');
  const zones = new Set(map.objectives.map((z) => zoneKey(z.cells)));
  if (!map.objectives.every((z) => zones.has(zoneKey(z.cells.map(rot))))) return false;
  return UNIT_CLASSES.every((cls) => {
    const [ax, ay] = rot(map.spawns.A[cls]);
    const [bx, by] = map.spawns.B[cls];
    return ax === bx && ay === by;
  });
}
