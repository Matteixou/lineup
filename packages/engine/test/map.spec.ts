import { describe, expect, it } from 'vitest';
import {
  RULES_VERSION,
  UNIT_STATS,
  createInitialState,
  isPointSymmetric,
  seedToState,
  validateMap,
  type GameMap,
} from '../src';
import { carrefour } from './helpers';

const variant = (change: (m: GameMap) => void): GameMap => {
  const copy = JSON.parse(JSON.stringify(carrefour)) as GameMap;
  change(copy);
  return copy;
};

describe('carte Carrefour', () => {
  it('est valide et symétrique par rotation de 180°', () => {
    expect(validateMap(carrefour)).toEqual([]);
    expect(isPointSymmetric(carrefour)).toBe(true);
  });

  it('a 2 zones d’objectif de 2×2 cases', () => {
    expect(carrefour.objectives).toHaveLength(2);
    for (const zone of carrefour.objectives) {
      const xs = new Set(zone.cells.map((c) => c[0]));
      const ys = new Set(zone.cells.map((c) => c[1]));
      expect([zone.cells.length, xs.size, ys.size]).toEqual([4, 2, 2]);
    }
  });

  it.each<[string, (m: GameMap) => void]>([
    ['une case', (m) => (m.tiles[0] = `#${m.tiles[0]!.slice(1)}`)],
    ['une zone', (m) => (m.objectives[0]!.cells[0] = [0, 0])],
    ['un départ', (m) => (m.spawns.B.scout = [0, 0])],
  ])('n’est plus symétrique si l’on déplace %s', (_label, change) => {
    expect(isPointSymmetric(variant(change))).toBe(false);
  });
});

describe('validateMap', () => {
  it.each<[string, (m: GameMap) => void, RegExp]>([
    ['dimensions', (m) => (m.width = 1), /dimensions/],
    ['nombre de lignes', (m) => m.tiles.pop(), /lignes/],
    ['longueur de ligne', (m) => (m.tiles[3] = '...'), /ligne 3/],
    ['caractère inconnu', (m) => (m.tiles[3] = 'x'.repeat(12)), /caractère/],
    ['zone sur un mur', (m) => (m.objectives[0]!.cells[0] = [2, 1]), /zone A case 0 sur un mur/],
    ['zone hors carte', (m) => (m.objectives[0]!.cells[0] = [12, 0]), /hors de la carte/],
    ['zone en double', (m) => (m.objectives[1]!.id = 'A'), /en double/],
    ['zone vide', (m) => (m.objectives[1]!.cells = []), /vide/],
    ['départ sur un mur', (m) => (m.spawns.A.scout = [2, 1]), /départ A-scout sur un mur/],
    ['départ partagé', (m) => (m.spawns.B.scout = m.spawns.A.scout), /déjà prise/],
  ])('détecte : %s', (_label, change, message) => {
    expect(validateMap(variant(change)).join('\n')).toMatch(message);
  });
});

describe('createInitialState', () => {
  it('place une unité de chaque classe par camp, PV au maximum, au tour 1', () => {
    const state = createInitialState({ map: carrefour, seed: 99n });
    expect(state.units.map((u) => u.id)).toEqual([
      'A-assault',
      'A-scout',
      'A-sentinel',
      'B-assault',
      'B-scout',
      'B-sentinel',
    ]);
    expect(
      state.units.every((u) => u.hp === UNIT_STATS[u.cls].maxHp && u.abilityReadyTurn === 1),
    ).toBe(true);
    expect(state.units.find((u) => u.id === 'B-scout')?.pos).toEqual(carrefour.spawns.B.scout);
    expect(state).toMatchObject({
      rulesVersion: RULES_VERSION,
      turn: 1,
      rng: seedToState(99n),
      effects: [],
      score: { A: 0, B: 0 },
      result: { status: 'in_progress' },
    });
    expect(state.map).toEqual(carrefour);
    expect(state.map).not.toBe(carrefour);
  });

  it('refuse une carte invalide', () => {
    expect(() => createInitialState({ map: variant((m) => m.tiles.pop()), seed: 1 })).toThrow(
      /invalide/,
    );
  });
});
