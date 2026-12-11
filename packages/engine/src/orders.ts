import { RULES, UNIT_STATS } from './config';
import {
  NEIGHBOUR_OFFSETS,
  cellKey,
  copyCell,
  inBounds,
  isCell,
  manhattan,
  sameCell,
} from './grid';
import { isLineClear } from './los';
import { indexMap, isWall, type MapIndex } from './map';
import { smokeKeys } from './vision';
import type { Cell, GameMap, GameState, Order, RejectReason, Side, Unit } from './types';

export type ValidationResult =
  { ok: true; order: Order; unit: Unit } | { ok: false; reason: RejectReason };

const reject = (reason: RejectReason): ValidationResult => ({ ok: false, reason });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Plus court chemin en 4 directions (les murs bloquent, les unités non), en au plus `maxSteps` cases.
 * Renvoie le trajet sans la case de départ, ou `null`. Ordre de voisinage fixe : résultat déterministe.
 */
export function findPath(map: GameMap, from: Cell, to: Cell, maxSteps: number): Cell[] | null {
  const idx = indexMap(map);
  if (!inBounds(idx, to) || isWall(idx, to)) return null;
  if (sameCell(from, to)) return [];
  const parent = bfs(idx, from, maxSteps);
  const target = cellKey(idx.width, to);
  if (!parent.has(target)) return null;
  const start = cellKey(idx.width, from);
  const path: Cell[] = [];
  for (let k = target; k !== start;) {
    path.push([k % idx.width, Math.floor(k / idx.width)]);
    const step = parent.get(k);
    if (!step) return null;
    k = step.prev;
  }
  return path.reverse();
}

/** Cases atteignables (hors case de départ) en au plus `maxSteps` cases, avec leur distance de marche. */
export function reachableCells(map: GameMap, from: Cell, maxSteps: number): Map<number, number> {
  const idx = indexMap(map);
  const start = cellKey(idx.width, from);
  const out = new Map<number, number>();
  for (const [k, { dist }] of bfs(idx, from, maxSteps)) if (k !== start) out.set(k, dist);
  return out;
}

function bfs(
  idx: MapIndex,
  from: Cell,
  maxSteps: number,
): Map<number, { prev: number; dist: number }> {
  const start = cellKey(idx.width, from);
  const seen = new Map<number, { prev: number; dist: number }>([[start, { prev: -1, dist: 0 }]]);
  let frontier = [start];
  for (let dist = 1; dist <= maxSteps && frontier.length > 0; dist++) {
    const next: number[] = [];
    for (const k of frontier) {
      const x = k % idx.width;
      const y = Math.floor(k / idx.width);
      for (const [ox, oy] of NEIGHBOUR_OFFSETS) {
        const nx = x + ox;
        const ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= idx.width || ny >= idx.height) continue;
        const nk = ny * idx.width + nx;
        if (seen.has(nk) || idx.walls[nk] === 1) continue;
        seen.set(nk, { prev: k, dist });
        next.push(nk);
      }
    }
    frontier = next;
  }
  return seen;
}

/** Ligne de tir valide depuis `from` vers `target`, avec les fumigènes donnés. */
export function canShootAt(
  map: GameMap,
  smoke: ReadonlySet<number>,
  from: Cell,
  target: Cell,
): boolean {
  const idx = indexMap(map);
  return !smoke.has(cellKey(idx.width, target)) && isLineClear(idx, smoke, from, target);
}

/** Les 3×3 (révélation) ou 2×2 (fumigène) cases couvertes par une capacité, coupées au bord de la carte. */
export function abilityArea(map: GameMap, ability: 'reveal' | 'smoke', target: Cell): Cell[] {
  const cells: Cell[] = [];
  const [x0, y0, size] =
    ability === 'reveal'
      ? [target[0] - RULES.revealRadius, target[1] - RULES.revealRadius, RULES.revealRadius * 2 + 1]
      : [target[0], target[1], RULES.smokeSize];
  for (let y = y0; y < y0 + size; y++) {
    for (let x = x0; x < x0 + size; x++) if (inBounds(map, [x, y])) cells.push([x, y]);
  }
  return cells;
}

/**
 * Valide un ordre reçu pour `side` contre l'état au début du tour.
 * L'entrée est traitée comme hostile : la forme est revérifiée et l'ordre renvoyé est une copie
 * propre (champs inconnus retirés). Le camp vient de l'appelant, jamais de l'ordre.
 */
export function validateOrder(state: GameState, side: Side, raw: unknown): ValidationResult {
  if (!isRecord(raw) || typeof raw.unitId !== 'string') return reject('malformed');
  const { type, unitId } = raw;
  if (type !== 'move' && type !== 'shoot' && type !== 'ability' && type !== 'hold') {
    return reject('malformed');
  }
  const unit = state.units.find((u) => u.id === unitId);
  if (!unit) return reject('unknown_unit');
  if (unit.side !== side) return reject('not_owner');
  const stats = UNIT_STATS[unit.cls];
  const idx = indexMap(state.map);

  switch (type) {
    case 'hold':
      return { ok: true, unit, order: { type: 'hold', unitId } };

    case 'move': {
      const path = raw.path;
      if (!Array.isArray(path) || path.length === 0 || !path.every(isCell))
        return reject('invalid_path');
      if (path.length > stats.move) return reject('path_too_long');
      let prev = unit.pos;
      for (const c of path) {
        if (!inBounds(idx, c) || isWall(idx, c) || manhattan(prev, c) !== 1)
          return reject('invalid_path');
        prev = c;
      }
      return { ok: true, unit, order: { type: 'move', unitId, path: path.map(copyCell) } };
    }

    case 'shoot': {
      const target = raw.target;
      if (!isCell(target)) return reject('malformed');
      if (!inBounds(idx, target) || isWall(idx, target)) return reject('invalid_target');
      const dist = manhattan(unit.pos, target);
      if (dist < 1 || dist > stats.range) return reject('out_of_range');
      if (!canShootAt(state.map, smokeKeys(state), unit.pos, target))
        return reject('no_line_of_sight');
      return { ok: true, unit, order: { type: 'shoot', unitId, target: copyCell(target) } };
    }

    case 'ability': {
      if (state.turn < unit.abilityReadyTurn) return reject('cooldown');
      const target = raw.target;
      if (!isCell(target)) return reject('malformed');
      if (!inBounds(idx, target)) return reject('invalid_target');
      const order: Order = { type: 'ability', unitId, target: copyCell(target) };
      switch (stats.ability) {
        case 'sprint':
          if (isWall(idx, target) || sameCell(unit.pos, target)) return reject('invalid_target');
          if (!findPath(state.map, unit.pos, target, stats.move + RULES.sprintBonus))
            return reject('unreachable');
          return { ok: true, unit, order };
        case 'reveal':
          if (manhattan(unit.pos, target) > RULES.revealRange) return reject('out_of_range');
          return { ok: true, unit, order };
        case 'smoke': {
          if (target[0] + RULES.smokeSize > idx.width || target[1] + RULES.smokeSize > idx.height) {
            return reject('invalid_target');
          }
          // Portée mesurée jusqu'à la case la plus proche de la zone : la même pour les deux camps,
          // alors qu'une mesure au coin haut-gauche avantagerait celui qui lance vers le bas.
          const nearest = Math.min(
            ...abilityArea(state.map, 'smoke', target).map((c) => manhattan(unit.pos, c)),
          );
          if (nearest > RULES.smokeRange) return reject('out_of_range');
          return { ok: true, unit, order };
        }
      }
    }
  }
}
