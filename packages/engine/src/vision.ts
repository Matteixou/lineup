import { RULES } from './config';
import { cellKey, compareCells, copyCell, keyToCell } from './grid';
import { isLineClear } from './los';
import { indexMap, type MapIndex } from './map';
import type { Cell, GameState, ObjectiveState, PlayerView, Side, Unit, ViewEffect } from './types';

/** Clés des cases enfumées. */
export function smokeKeys(state: GameState): Set<number> {
  const keys = new Set<number>();
  for (const effect of state.effects) {
    if (effect.kind !== 'smoke') continue;
    for (const c of effect.cells) keys.add(cellKey(state.map.width, c));
  }
  return keys;
}

/** Ajoute à `into` les cases vues par une unité placée en `pos`. */
function addUnitVision(
  idx: MapIndex,
  smoke: ReadonlySet<number>,
  pos: Cell,
  into: Set<number>,
): void {
  const r = RULES.visionRange;
  for (let dy = -r; dy <= r; dy++) {
    const y = pos[1] + dy;
    if (y < 0 || y >= idx.height) continue;
    const span = r - Math.abs(dy);
    for (let dx = -span; dx <= span; dx++) {
      const x = pos[0] + dx;
      if (x < 0 || x >= idx.width) continue;
      const k = y * idx.width + x;
      if (into.has(k) || smoke.has(k)) continue;
      if (isLineClear(idx, smoke, pos, [x, y])) into.add(k);
    }
  }
}

/**
 * Cases visibles par un camp : union des visions de ses unités vivantes et de ses révélations,
 * moins les cases enfumées (jamais visibles).
 */
export function visibleKeys(state: GameState, side: Side): Set<number> {
  const idx = indexMap(state.map);
  const smoke = smokeKeys(state);
  const visible = new Set<number>();
  for (const unit of state.units) {
    if (unit.side === side) addUnitVision(idx, smoke, unit.pos, visible);
  }
  for (const effect of state.effects) {
    if (effect.kind !== 'reveal' || effect.side !== side) continue;
    for (const c of effect.cells) {
      const k = cellKey(idx.width, c);
      if (!smoke.has(k)) visible.add(k);
    }
  }
  return visible;
}

/** Contrôle des zones d'objectif : un camp contrôle une zone s'il est seul à l'occuper. */
export function objectiveStates(state: GameState): ObjectiveState[] {
  return state.map.objectives.map((zone) => {
    const present = new Set<Side>();
    for (const unit of state.units) {
      if (zone.cells.some((c) => c[0] === unit.pos[0] && c[1] === unit.pos[1]))
        present.add(unit.side);
    }
    const [only] = present;
    return {
      id: zone.id,
      cells: zone.cells.map(copyCell),
      controlledBy: present.size === 1 && only !== undefined ? only : null,
    };
  });
}

const copyUnit = (u: Unit): Unit => ({ ...u, pos: copyCell(u.pos) });

/**
 * La vue d'un joueur. Ne contient jamais d'unité ennemie hors de sa vision.
 * Fumigènes et contrôle des zones sont publics ; les révélations adverses ne le sont pas.
 */
export function viewFor(state: GameState, side: Side): PlayerView {
  const visible = visibleKeys(state, side);
  const width = state.map.width;
  const effects: ViewEffect[] = state.effects
    .filter((e) => e.kind === 'smoke' || e.side === side)
    .map((e) => ({
      kind: e.kind,
      side: e.side,
      cells: e.cells.map(copyCell),
      lastTurn: e.lastTurn,
    }));
  return {
    side,
    turn: state.turn,
    myUnits: state.units.filter((u) => u.side === side).map(copyUnit),
    visibleEnemies: state.units
      .filter((u) => u.side !== side && visible.has(cellKey(width, u.pos)))
      .map(copyUnit),
    visibleCells: [...visible].map((k) => keyToCell(width, k)).sort(compareCells),
    effects,
    objectives: objectiveStates(state),
    score: { ...state.score },
    result: { ...state.result },
  };
}
