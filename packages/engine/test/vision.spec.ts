import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  RULES,
  cellKey,
  indexMap,
  isLineClear,
  lineCells,
  viewFor,
  visibleKeys,
  type Cell,
} from '../src';
import { buildState, carrefour, drawMap, unit } from './helpers';

const cellArb = fc.tuple(
  fc.integer({ min: 0, max: 11 }),
  fc.integer({ min: 0, max: 11 }),
) as fc.Arbitrary<Cell>;

describe('ligne de vue', () => {
  it('le tracé de Bresenham relie les deux extrémités, sans trou', () => {
    expect(lineCells([0, 0], [4, 2])).toEqual([
      [0, 0],
      [1, 1],
      [2, 1],
      [3, 2],
      [4, 2],
    ]);
    fc.assert(
      fc.property(cellArb, cellArb, (a, b) => {
        const cells = lineCells(a, b);
        const ends = [cells[0], cells[cells.length - 1]];
        expect(ends).toContainEqual(a);
        expect(ends).toContainEqual(b);
        for (let i = 1; i < cells.length; i++) {
          const [p, q] = [cells[i - 1]!, cells[i]!];
          expect(Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]))).toBe(1);
        }
      }),
    );
  });

  it('est symétrique : A voit B si et seulement si B voit A', () => {
    const idx = indexMap(carrefour);
    const smoke = new Set([cellKey(12, [5, 5]), cellKey(12, [6, 6])]);
    fc.assert(
      fc.property(cellArb, cellArb, (a, b) => {
        expect(isLineClear(idx, smoke, a, b)).toBe(isLineClear(idx, smoke, b, a));
      }),
      { numRuns: 5000 },
    );
  });

  it('est la même pour une position et son image tournée de 180° (équité entre camps)', () => {
    // Exemple trouvé par le test miroir : un seul tracé de Bresenham donnait des résultats différents.
    const idx = indexMap(carrefour);
    const rot = (c: Cell): Cell => [11 - c[0], 11 - c[1]];
    expect(isLineClear(idx, new Set(), [6, 1], [10, 3])).toBe(
      isLineClear(idx, new Set(), rot([6, 1]), rot([10, 3])),
    );
    fc.assert(
      fc.property(cellArb, cellArb, (a, b) => {
        expect(isLineClear(idx, new Set(), a, b)).toBe(isLineClear(idx, new Set(), rot(a), rot(b)));
      }),
      { numRuns: 5000 },
    );
  });

  it('les murs et les fumigènes bloquent, pas les extrémités', () => {
    const map = drawMap(['.....', '..#..', '.....'], []);
    const idx = indexMap(map);
    expect(isLineClear(idx, new Set(), [0, 1], [4, 1])).toBe(false);
    expect(isLineClear(idx, new Set(), [0, 1], [2, 1])).toBe(true);
    expect(isLineClear(idx, new Set(), [0, 0], [4, 0])).toBe(true);
    expect(isLineClear(idx, new Set([2]), [0, 0], [4, 0])).toBe(false);
    expect(isLineClear(idx, new Set([0]), [0, 0], [4, 0])).toBe(true);
  });
});

describe('vision', () => {
  it('une unité voit à 5 cases (distance de Manhattan) sur une carte dégagée', () => {
    const state = buildState({ A: [unit('a1', { at: [6, 6] })] });
    const visible = visibleKeys(state, 'A');
    expect(visible.size).toBe(2 * RULES.visionRange * (RULES.visionRange + 1) + 1);
    expect(visible.has(cellKey(12, [6, 11]))).toBe(true);
    expect(visible.has(cellKey(12, [7, 11]))).toBe(false);
  });

  it('un mur cache ce qui est derrière lui, mais reste visible', () => {
    const map = drawMap(['.......', '.......', '...#...', '.......', '.......'], []);
    const state = buildState(
      { A: [unit('a1', { at: [3, 4] })], B: [unit('b1', { at: [3, 0] })] },
      { map },
    );
    const view = viewFor(state, 'A');
    expect(view.visibleCells).toContainEqual([3, 2]);
    expect(view.visibleCells).not.toContainEqual([3, 1]);
    expect(view.visibleEnemies).toEqual([]);
  });

  it('un joueur voit l’union des visions de ses unités vivantes', () => {
    const state = buildState({
      A: [unit('a1', { at: [0, 0] }), unit('a2', { at: [11, 11] })],
      B: [unit('b1', { at: [0, 3] }), unit('b2', { at: [11, 8] }), unit('b3', { at: [6, 5] })],
    });
    expect(viewFor(state, 'A').visibleEnemies.map((u) => u.id)).toEqual(['b1', 'b2']);
  });

  it('la vue d’un joueur ne contient que ses unités, les ennemis visibles et des données publiques', () => {
    const state = buildState(
      {
        A: [unit('a1', { at: [2, 2], cls: 'sentinel' })],
        B: [unit('b1', { at: [9, 9], cls: 'scout' })],
      },
      {
        turn: 3,
        effects: [
          { kind: 'smoke', side: 'B', unitId: 'b1', cells: [[6, 6]], lastTurn: 4 },
          { kind: 'reveal', side: 'B', unitId: 'b1', cells: [[2, 2]], lastTurn: 3 },
          { kind: 'reveal', side: 'A', unitId: 'a1', cells: [[9, 9]], lastTurn: 3 },
        ],
        score: { A: 2, B: 5 },
      },
    );
    const view = viewFor(state, 'A');
    expect(view).toMatchObject({
      side: 'A',
      turn: 3,
      score: { A: 2, B: 5 },
      result: { status: 'in_progress' },
    });
    expect(view.myUnits.map((u) => u.id)).toEqual(['a1']);
    expect(view.visibleEnemies.map((u) => u.id)).toEqual(['b1']);
    expect(view.effects).toEqual([
      { kind: 'smoke', side: 'B', cells: [[6, 6]], lastTurn: 4 },
      { kind: 'reveal', side: 'A', cells: [[9, 9]], lastTurn: 3 },
    ]);
    expect(JSON.stringify(view)).not.toContain('unitId');
  });

  it('la vue est une copie : la modifier ne change pas l’état', () => {
    const state = buildState({ A: [unit('a1', { at: [2, 2] })] });
    const view = viewFor(state, 'A');
    (view.myUnits[0] as { hp: number }).hp = 1;
    view.score.A = 99;
    expect(state.units[0]?.hp).toBe(100);
    expect(state.score.A).toBe(0);
  });
});
