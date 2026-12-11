import { RULES_VERSION, UNIT_STATS } from './config';
import { copyCell } from './grid';
import { validateMap } from './map';
import { seedToState } from './rng';
import { SIDES, UNIT_CLASSES, type GameMap, type GameState, type Unit } from './types';

export interface NewGameOptions {
  map: GameMap;
  /** Graine de la partie (colonne `matches.seed`). */
  seed: bigint | number | string;
}

/** État initial : une unité de chaque classe par camp, sur les cases de départ de la carte. */
export function createInitialState({ map, seed }: NewGameOptions): GameState {
  const errors = validateMap(map);
  if (errors.length > 0) throw new Error(`carte ${map.id} invalide : ${errors.join(' ; ')}`);
  const units: Unit[] = [];
  for (const side of SIDES) {
    for (const cls of UNIT_CLASSES) {
      units.push({
        id: `${side}-${cls}`,
        side,
        cls,
        pos: copyCell(map.spawns[side][cls]),
        hp: UNIT_STATS[cls].maxHp,
        abilityReadyTurn: 1,
      });
    }
  }
  units.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    rulesVersion: RULES_VERSION,
    map: JSON.parse(JSON.stringify(map)) as GameMap,
    turn: 1,
    rng: seedToState(seed),
    units,
    effects: [],
    score: { A: 0, B: 0 },
    result: { status: 'in_progress' },
  };
}
