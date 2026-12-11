import { describe, expect, it } from 'vitest';
import {
  eventsFor,
  resolveTurnWithEvents,
  visibleKeys,
  cellKey,
  type GameState,
  type Side,
  type TurnEvent,
  type TurnOrders,
} from '../src';
import { buildState, unit } from './helpers';

/** Résout le tour et renvoie les événements filtrés pour `side`. */
function seenBy(state: GameState, orders: TurnOrders, side: Side) {
  const outcome = resolveTurnWithEvents(state, orders);
  return { ...outcome, filtered: eventsFor(outcome.events, outcome.state, side) };
}

/** Identifiants des ennemis vivants hors de la vision de `side` à la fin du tour. */
function hiddenEnemyIds(next: GameState, side: Side): string[] {
  const visible = visibleKeys(next, side);
  return next.units
    .filter((u) => u.side !== side && !visible.has(cellKey(next.map.width, u.pos)))
    .map((u) => u.id);
}

const mentions = (events: TurnEvent[], id: string) => JSON.stringify(events).includes(`"${id}"`);

describe('filtrage des événements par la vision', () => {
  it('un ennemi qui sort du brouillard : seule la fin visible du trajet est transmise', () => {
    const state = buildState({ A: [unit('a1', { at: [2, 2] })], B: [unit('b1', { at: [2, 9] })] });
    const orders: TurnOrders = {
      B: [
        {
          type: 'move',
          unitId: 'b1',
          path: [
            [2, 8],
            [2, 7],
            [2, 6],
          ],
        },
      ],
    };
    const { filtered } = seenBy(state, orders, 'A');
    expect(filtered).toEqual([
      {
        type: 'moved',
        side: 'B',
        unitId: 'b1',
        from: null,
        to: [2, 6],
        path: [
          [2, 7],
          [2, 6],
        ],
      },
    ]);
    expect(seenBy(state, orders, 'B').filtered[0]).toMatchObject({ from: [2, 9] });
  });

  it('un ennemi entièrement visible garde son point de départ', () => {
    const state = buildState({ A: [unit('a1', { at: [2, 2] })], B: [unit('b1', { at: [4, 4] })] });
    const { filtered } = seenBy(
      state,
      { B: [{ type: 'move', unitId: 'b1', path: [[4, 3]] }] },
      'A',
    );
    expect(filtered[0]).toMatchObject({ from: [4, 4], path: [[4, 3]] });
  });

  it('un ennemi qui rentre dans le brouillard disparaît sans laisser de trace', () => {
    const state = buildState({ A: [unit('a1', { at: [2, 2] })], B: [unit('b1', { at: [2, 6] })] });
    const { filtered, state: next } = seenBy(
      state,
      {
        B: [
          {
            type: 'move',
            unitId: 'b1',
            path: [
              [2, 7],
              [2, 8],
              [2, 9],
            ],
          },
        ],
      },
      'A',
    );
    expect(hiddenEnemyIds(next, 'A')).toEqual(['b1']);
    expect(filtered).toEqual([]);
  });

  it('un tir à l’aveugle ne dit pas s’il a touché ; la mort est publique, pas sa position', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 2], cls: 'sentinel' })],
      B: [unit('b1', { at: [2, 8], hp: 30 }), unit('b2', { at: [11, 11] })],
    });
    const orders: TurnOrders = { A: [{ type: 'shoot', unitId: 'a1', target: [2, 8] }] };
    expect(seenBy(state, orders, 'A').filtered).toEqual([
      { type: 'shot', side: 'A', unitId: 'a1', from: [2, 2], target: [2, 8] },
      { type: 'killed', side: 'B', unitId: 'b1', at: null },
    ]);
    // B ne voit pas le tireur : seuls ses propres dégâts et sa perte lui sont transmis.
    expect(seenBy(state, orders, 'B').filtered.map((e) => e.type)).toEqual(['damaged', 'killed']);
  });

  it('un tir ennemi visible est transmis avec son résultat', () => {
    const state = buildState({ A: [unit('a1', { at: [2, 2] })], B: [unit('b1', { at: [2, 5] })] });
    const { filtered } = seenBy(
      state,
      { B: [{ type: 'shoot', unitId: 'b1', target: [2, 2] }] },
      'A',
    );
    expect(filtered.map((e) => e.type)).toEqual(['shot', 'damaged']);
    expect(filtered[0]).toMatchObject({ hit: true });
  });

  it('les dégâts d’un ennemi caché ne sont pas transmis', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 2], cls: 'sentinel' })],
      B: [unit('b1', { at: [2, 8] })],
    });
    const { filtered } = seenBy(
      state,
      { A: [{ type: 'shoot', unitId: 'a1', target: [2, 8] }] },
      'A',
    );
    expect(mentions(filtered, 'b1')).toBe(false);
  });

  it('un fumigène ennemi est public, mais pas son lanceur s’il est caché', () => {
    const state = buildState({
      A: [unit('a1', { at: [5, 2] })],
      B: [unit('b1', { at: [6, 10], cls: 'sentinel' })],
    });
    const { filtered } = seenBy(
      state,
      { B: [{ type: 'ability', unitId: 'b1', target: [5, 7] }] },
      'A',
    );
    expect(filtered).toEqual([
      {
        type: 'ability',
        ability: 'smoke',
        side: 'B',
        unitId: null,
        from: null,
        target: [5, 7],
        cells: [
          [5, 7],
          [6, 7],
          [5, 8],
          [6, 8],
        ],
      },
    ]);
  });

  it('un fumigène lancé par un ennemi visible garde son lanceur', () => {
    const state = buildState({
      A: [unit('a1', { at: [5, 2] })],
      B: [unit('b1', { at: [5, 5], cls: 'sentinel' })],
    });
    const { filtered } = seenBy(
      state,
      { B: [{ type: 'ability', unitId: 'b1', target: [7, 7] }] },
      'A',
    );
    expect(filtered[0]).toMatchObject({ unitId: 'b1', from: [5, 5] });
  });

  it('une révélation ennemie n’est jamais transmise', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 2] })],
      B: [unit('b1', { at: [2, 7], cls: 'scout' })],
    });
    const { filtered } = seenBy(
      state,
      { B: [{ type: 'ability', unitId: 'b1', target: [2, 2] }] },
      'A',
    );
    expect(filtered).toEqual([]);
  });

  it('un sprint ennemi n’est transmis que s’il est entièrement visible', () => {
    const state = buildState({ A: [unit('a1', { at: [2, 2] })], B: [unit('b1', { at: [2, 4] })] });
    const visible = seenBy(state, { B: [{ type: 'ability', unitId: 'b1', target: [4, 5] }] }, 'A');
    expect(visible.filtered.map((e) => e.type)).toEqual(['ability', 'moved']);
    const away = seenBy(state, { B: [{ type: 'ability', unitId: 'b1', target: [2, 9] }] }, 'A');
    expect(away.filtered).toEqual([]);
  });

  it('un déplacement ennemi bloqué ne révèle pas une case cachée', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 2] })],
      B: [unit('b1', { at: [2, 6] }), unit('b2', { at: [2, 8] })],
    });
    const { filtered, state: next } = seenBy(
      state,
      {
        B: [
          {
            type: 'move',
            unitId: 'b1',
            path: [
              [2, 7],
              [2, 8],
            ],
          },
        ],
      },
      'A',
    );
    expect(filtered).toEqual([
      { type: 'blocked', side: 'B', unitId: 'b1', action: 'move', at: [2, 6], target: null },
    ]);
    expect(hiddenEnemyIds(next, 'A')).toEqual(['b2']);
    expect(mentions(filtered, 'b2')).toBe(false);
  });

  it('un tir ennemi bloqué par un fumigène n’est pas transmis si la fumée cache le tireur', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 2], cls: 'sentinel' })],
      B: [unit('b1', { at: [2, 5] })],
    });
    // Le fumigène couvre (1,3) (2,3) (1,4) (2,4) : il coupe la ligne entre (2,2) et (2,5).
    const outcome = resolveTurnWithEvents(state, {
      A: [{ type: 'ability', unitId: 'a1', target: [1, 3] }],
      B: [{ type: 'shoot', unitId: 'b1', target: [2, 2] }],
    });
    expect(eventsFor(outcome.events, outcome.state, 'A').map((e) => e.type)).toEqual(['ability']);
    const forB = eventsFor(outcome.events, outcome.state, 'B');
    expect(forB.map((e) => e.type)).toEqual(['ability', 'blocked']);
    expect(forB[0]).toMatchObject({ unitId: null, from: null });
  });

  it('les captures de zones sont publiques', () => {
    const state = buildState({ A: [unit('a1', { at: [8, 8] })], B: [unit('b1', { at: [0, 5] })] });
    expect(seenBy(state, {}, 'A').filtered).toEqual([{ type: 'captured', zone: 'A', side: 'B' }]);
  });
});
