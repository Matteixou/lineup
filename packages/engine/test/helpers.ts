import carrefourJson from '../../../maps/carrefour.json';
import {
  RULES_VERSION,
  UNIT_STATS,
  type Cell,
  type Effect,
  type GameMap,
  type GameState,
  type ObjectiveZone,
  type Score,
  type Side,
  type Unit,
  type UnitClass,
} from '../src';

export const carrefour = carrefourJson as unknown as GameMap;

const DEFAULT_SPAWNS: GameMap['spawns'] = {
  A: { assault: [5, 11], scout: [3, 11], sentinel: [8, 11] },
  B: { assault: [6, 0], scout: [8, 0], sentinel: [3, 0] },
};

const DEFAULT_ZONES: ObjectiveZone[] = [
  {
    id: 'A',
    cells: [
      [0, 5],
      [1, 5],
      [0, 6],
      [1, 6],
    ],
  },
  {
    id: 'B',
    cells: [
      [10, 5],
      [11, 5],
      [10, 6],
      [11, 6],
    ],
  },
];

/** Carte de test dessinée ligne par ligne (`.` sol, `#` mur, `+` couverture). */
export function drawMap(rows: string[], objectives: ObjectiveZone[] = DEFAULT_ZONES): GameMap {
  return {
    id: 'test',
    version: 1,
    name: 'Test',
    width: rows[0]!.length,
    height: rows.length,
    tiles: rows,
    objectives,
    spawns: DEFAULT_SPAWNS,
  };
}

/** Carte 12×12 sans obstacle, zones sur les bords gauche et droit. */
export const openMap = (objectives: ObjectiveZone[] = DEFAULT_ZONES): GameMap =>
  drawMap(
    Array.from({ length: 12 }, () => '.'.repeat(12)),
    objectives,
  );

interface UnitSpec {
  at: Cell;
  hp?: number;
  cls?: UnitClass;
  readyTurn?: number;
}

export type PendingUnit = (side: Side) => Unit;

export const unit =
  (id: string, spec: UnitSpec): PendingUnit =>
  (side) => {
    const cls = spec.cls ?? 'assault';
    return {
      id,
      side,
      cls,
      pos: spec.at,
      hp: spec.hp ?? UNIT_STATS[cls].maxHp,
      abilityReadyTurn: spec.readyTurn ?? 1,
    };
  };

interface StateOptions {
  map?: GameMap;
  turn?: number;
  effects?: Effect[];
  score?: Score;
}

export function buildState(
  sides: { A?: PendingUnit[]; B?: PendingUnit[] },
  opts: StateOptions = {},
): GameState {
  const units = [
    ...(sides.A ?? []).map((make) => make('A')),
    ...(sides.B ?? []).map((make) => make('B')),
  ].sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    rulesVersion: RULES_VERSION,
    map: opts.map ?? openMap(),
    turn: opts.turn ?? 1,
    rng: 1,
    units,
    effects: opts.effects ?? [],
    score: opts.score ?? { A: 0, B: 0 },
    result: { status: 'in_progress' },
  };
}

export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

export const unitById = (state: GameState, id: string): Unit | undefined =>
  state.units.find((u) => u.id === id);
