// packages/engine/test/resolveTurn.spec.ts
import { describe, expect, it } from 'vitest';
import {
  RULES,
  UNIT_STATS,
  forfeit,
  resolveTurn,
  resolveTurnWithEvents,
  viewFor,
  type Cell,
  type TurnEvent,
} from '../src';
import { buildState, deepFreeze, drawMap, unit, unitById } from './helpers';

const ofType = <T extends TurnEvent['type']>(events: TurnEvent[], type: T) =>
  events.filter((e): e is Extract<TurnEvent, { type: T }> => e.type === type);

describe('tirs simultanés', () => {
  it('deux unités qui se tirent dessus peuvent mourir ensemble', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 2], hp: 20 })],
      B: [unit('b1', { at: [2, 5], hp: 20 })],
    });

    const next = resolveTurn(state, {
      A: [{ type: 'shoot', unitId: 'a1', target: [2, 5] }],
      B: [{ type: 'shoot', unitId: 'b1', target: [2, 2] }],
    });

    // Les morts sont retirées APRÈS tous les tirs : aucun camp n'a l'avantage
    expect(next.units).toHaveLength(0);
    expect(next.result).toEqual({ status: 'finished', reason: 'draw' });
  });

  it('les dégâts de plusieurs tirs s’additionnent et les PV ne descendent pas sous 0', () => {
    const state = buildState({
      A: [unit('a1', { at: [3, 2] }), unit('a2', { at: [5, 2], cls: 'sentinel' })],
      B: [unit('b1', { at: [4, 4], hp: 50 }), unit('b2', { at: [8, 8] })],
    });
    const { state: next, events } = resolveTurnWithEvents(state, {
      A: [
        { type: 'shoot', unitId: 'a1', target: [4, 4] },
        { type: 'shoot', unitId: 'a2', target: [4, 4] },
      ],
    });
    expect(unitById(next, 'b1')).toBeUndefined();
    expect(ofType(events, 'damaged').map((e) => e.hp)).toEqual([15, 0]);
    expect(ofType(events, 'killed')).toEqual([
      { type: 'killed', side: 'B', unitId: 'b1', at: [4, 4] },
    ]);
  });

  it('un tir vise une case : il touche l’ennemi qui vient d’y entrer', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 2] })],
      B: [unit('b1', { at: [5, 4] })],
    });
    const { state: next, events } = resolveTurnWithEvents(state, {
      A: [{ type: 'shoot', unitId: 'a1', target: [4, 2] }],
      B: [
        {
          type: 'move',
          unitId: 'b1',
          path: [
            [5, 3],
            [5, 2],
            [4, 2],
          ],
        },
      ],
    });
    expect(unitById(next, 'b1')?.hp).toBe(100 - UNIT_STATS.assault.damage);
    expect(ofType(events, 'shot')[0]?.hit).toBe(true);
  });

  it('un ennemi qui quitte la case visée fait manquer le tir', () => {
    const state = buildState({ A: [unit('a1', { at: [2, 2] })], B: [unit('b1', { at: [4, 2] })] });
    const { state: next, events } = resolveTurnWithEvents(state, {
      A: [{ type: 'shoot', unitId: 'a1', target: [4, 2] }],
      B: [{ type: 'move', unitId: 'b1', path: [[4, 3]] }],
    });
    expect(unitById(next, 'b1')?.hp).toBe(100);
    expect(ofType(events, 'shot')[0]?.hit).toBe(false);
  });

  it('pas de tir allié', () => {
    const state = buildState({ A: [unit('a1', { at: [2, 2] }), unit('a2', { at: [4, 2] })] });
    const next = resolveTurn(state, { A: [{ type: 'shoot', unitId: 'a1', target: [4, 2] }] });
    expect(unitById(next, 'a2')?.hp).toBe(100);
  });

  it.each([
    ['assault', 17],
    ['scout', 12],
    ['sentinel', 20],
  ] as const)(
    'la couverture basse divise les dégâts par deux, arrondis à l’inférieur (%s : %i)',
    (cls, amount) => {
      const map = drawMap(['......', '......', '...+..', '......', '......', '......'], []);
      const state = buildState(
        { A: [unit('a1', { at: [1, 2], cls })], B: [unit('b1', { at: [3, 2] })] },
        { map },
      );
      const { events } = resolveTurnWithEvents(state, {
        A: [{ type: 'shoot', unitId: 'a1', target: [3, 2] }],
      });
      expect(ofType(events, 'damaged')[0]).toMatchObject({ amount, covered: true });
    },
  );
});

describe('déplacements simultanés', () => {
  it('déplace une unité le long de son trajet', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })] });
    const { state: next, events } = resolveTurnWithEvents(state, {
      A: [
        {
          type: 'move',
          unitId: 'a1',
          path: [
            [4, 3],
            [4, 4],
            [5, 4],
          ],
        },
      ],
    });
    expect(unitById(next, 'a1')?.pos).toEqual([5, 4]);
    expect(events).toEqual([
      {
        type: 'moved',
        side: 'A',
        unitId: 'a1',
        from: [3, 3],
        to: [5, 4],
        path: [
          [4, 3],
          [4, 4],
          [5, 4],
        ],
      },
    ]);
  });

  it('deux unités qui visent la même case restent sur place', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [5, 3] })] });
    const { state: next, events } = resolveTurnWithEvents(state, {
      A: [{ type: 'move', unitId: 'a1', path: [[4, 3]] }],
      B: [{ type: 'move', unitId: 'b1', path: [[4, 3]] }],
    });
    expect(unitById(next, 'a1')?.pos).toEqual([3, 3]);
    expect(unitById(next, 'b1')?.pos).toEqual([5, 3]);
    expect(ofType(events, 'blocked')).toHaveLength(2);
  });

  it('une unité ne peut pas finir sur la case d’une unité immobile', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [4, 3] })] });
    const next = resolveTurn(state, { A: [{ type: 'move', unitId: 'a1', path: [[4, 3]] }] });
    expect(unitById(next, 'a1')?.pos).toEqual([3, 3]);
  });

  it('les chaînes et les échanges de cases sont permis', () => {
    const state = buildState({
      A: [unit('a1', { at: [3, 3] }), unit('a2', { at: [4, 3] })],
      B: [unit('b1', { at: [7, 7] }), unit('b2', { at: [8, 7] })],
    });
    const next = resolveTurn(state, {
      A: [
        { type: 'move', unitId: 'a1', path: [[4, 3]] },
        { type: 'move', unitId: 'a2', path: [[5, 3]] },
      ],
      B: [
        { type: 'move', unitId: 'b1', path: [[8, 7]] },
        { type: 'move', unitId: 'b2', path: [[7, 7]] },
      ],
    });
    expect(next.units.map((u) => [u.id, u.pos])).toEqual([
      ['a1', [4, 3]],
      ['a2', [5, 3]],
      ['b1', [8, 7]],
      ['b2', [7, 7]],
    ]);
  });

  it('un renvoi en cascade bloque aussi l’unité qui visait la case libérée', () => {
    const state = buildState({
      A: [unit('a1', { at: [3, 1] }), unit('a2', { at: [3, 2] })],
      B: [unit('b1', { at: [4, 3] })],
    });
    const next = resolveTurn(state, {
      A: [
        { type: 'move', unitId: 'a1', path: [[3, 2]] },
        { type: 'move', unitId: 'a2', path: [[3, 3]] },
      ],
      B: [{ type: 'move', unitId: 'b1', path: [[3, 3]] }],
    });
    expect(next.units.map((u) => u.pos)).toEqual([
      [3, 1],
      [3, 2],
      [4, 3],
    ]);
  });

  it('les unités ne bloquent pas les trajets, seule la case d’arrivée compte', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [4, 3] })] });
    const next = resolveTurn(state, {
      A: [
        {
          type: 'move',
          unitId: 'a1',
          path: [
            [4, 3],
            [5, 3],
          ],
        },
      ],
    });
    expect(unitById(next, 'a1')?.pos).toEqual([5, 3]);
  });

  it('un trajet qui revient à son point de départ ne déplace pas l’unité', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })] });
    const { state: next, events } = resolveTurnWithEvents(state, {
      A: [
        {
          type: 'move',
          unitId: 'a1',
          path: [
            [4, 3],
            [3, 3],
          ],
        },
      ],
    });
    expect(unitById(next, 'a1')?.pos).toEqual([3, 3]);
    expect(events).toEqual([]);
  });
});

describe('capacités', () => {
  it('Sprint : l’Assaut se déplace ce tour-ci de déplacement + 2 cases, en contournant les murs', () => {
    const map = drawMap(
      ['........', '..#.....', '..#.....', '........', '........', '........'],
      [],
    );
    const state = buildState({ A: [unit('a1', { at: [1, 1] })] }, { map, turn: 4 });
    const { state: next, events } = resolveTurnWithEvents(state, {
      A: [{ type: 'ability', unitId: 'a1', target: [3, 2] }],
    });
    const a1 = unitById(next, 'a1');
    expect(a1?.pos).toEqual([3, 2]);
    expect(a1?.abilityReadyTurn).toBe(4 + UNIT_STATS.assault.cooldown);
    expect(ofType(events, 'moved')[0]?.path).toHaveLength(5);
    expect(ofType(events, 'ability')[0]).toMatchObject({
      ability: 'sprint',
      unitId: 'a1',
      target: [3, 2],
    });
  });

  it('Sprint : la recharge bloque la capacité pendant 3 tours', () => {
    let state = buildState({ A: [unit('a1', { at: [0, 0] })], B: [unit('b1', { at: [11, 11] })] });
    const sprint = (to: Cell) => ({ A: [{ type: 'ability' as const, unitId: 'a1', target: to }] });
    const first = resolveTurnWithEvents(state, sprint([5, 0]));
    expect(first.rejected).toEqual([]);
    state = first.state;
    for (const turn of [2, 3]) {
      const outcome = resolveTurnWithEvents(state, sprint([5, 1]));
      expect(state.turn).toBe(turn);
      expect(outcome.rejected[0]?.reason).toBe('cooldown');
      state = outcome.state;
    }
    expect(resolveTurnWithEvents(state, sprint([5, 2])).rejected).toEqual([]);
  });

  it('Sprint : soumis aux mêmes conflits que les autres déplacements', () => {
    const state = buildState({ A: [unit('a1', { at: [0, 0] })], B: [unit('b1', { at: [5, 1] })] });
    const next = resolveTurn(state, {
      A: [{ type: 'ability', unitId: 'a1', target: [5, 0] }],
      B: [{ type: 'move', unitId: 'b1', path: [[5, 0]] }],
    });
    expect(unitById(next, 'a1')?.pos).toEqual([0, 0]);
    expect(unitById(next, 'b1')?.pos).toEqual([5, 1]);
  });

  it('Fumigène : agit dès ce tour (bloque les tirs) et dure les 2 tours suivants', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 3] })],
      B: [unit('b1', { at: [6, 3], cls: 'sentinel' })],
    });
    const t1 = resolveTurnWithEvents(state, {
      A: [{ type: 'shoot', unitId: 'a1', target: [6, 3] }],
      B: [{ type: 'ability', unitId: 'b1', target: [4, 3] }],
    });
    expect(unitById(t1.state, 'b1')?.hp).toBe(120);
    expect(ofType(t1.events, 'blocked')[0]).toMatchObject({ action: 'shoot', unitId: 'a1' });
    expect(t1.state.effects).toEqual([
      {
        kind: 'smoke',
        side: 'B',
        unitId: 'b1',
        cells: [
          [4, 3],
          [5, 3],
          [4, 4],
          [5, 4],
        ],
        lastTurn: 3,
      },
    ]);
    const t2 = resolveTurn(t1.state, {});
    expect(t2.effects).toHaveLength(1);
    const t3 = resolveTurn(t2, {});
    expect(t3.effects).toHaveLength(0);
  });

  it('Fumigène : on ne voit pas une unité dedans, même à côté, mais elle voit dehors', () => {
    const state = buildState(
      { A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [4, 3] })] },
      { effects: [{ kind: 'smoke', side: 'B', unitId: 'x', cells: [[4, 3]], lastTurn: 9 }] },
    );
    expect(viewFor(state, 'A').visibleEnemies).toEqual([]);
    expect(viewFor(state, 'B').visibleEnemies.map((u) => u.id)).toEqual(['a1']);
  });

  it('Révélation : la zone 3×3 est visible à la planification suivante seulement', () => {
    const state = buildState({
      A: [unit('a1', { at: [0, 3], cls: 'scout' })],
      B: [unit('b1', { at: [5, 6] })],
    });
    expect(viewFor(state, 'A').visibleEnemies).toEqual([]);
    const t1 = resolveTurn(state, { A: [{ type: 'ability', unitId: 'a1', target: [4, 5] }] });
    expect(viewFor(t1, 'A').visibleEnemies.map((u) => u.id)).toEqual(['b1']);
    expect(viewFor(t1, 'B').effects).toEqual([]);
    const t2 = resolveTurn(t1, {});
    expect(viewFor(t2, 'A').visibleEnemies).toEqual([]);
  });

  it('utiliser une capacité occupe l’unité pour le tour', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 2], cls: 'sentinel' })],
      B: [unit('b1', { at: [2, 4] })],
    });
    const { events, rejected } = resolveTurnWithEvents(state, {
      A: [
        { type: 'ability', unitId: 'a1', target: [8, 8] },
        { type: 'shoot', unitId: 'a1', target: [2, 4] },
      ],
    });
    expect(rejected.map((r) => r.reason)).toEqual(['out_of_range', 'duplicate']);
    expect(events).toEqual([]);
  });
});

describe('ordres', () => {
  it('un ordre invalide est remplacé par « tenir » et renvoyé avec son motif', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [8, 8] })] });
    const order = {
      type: 'move' as const,
      unitId: 'a1',
      path: [
        [4, 3],
        [5, 3],
        [6, 3],
        [7, 3],
      ] as Cell[],
    };
    const { state: next, rejected } = resolveTurnWithEvents(state, { A: [order] });
    expect(unitById(next, 'a1')?.pos).toEqual([3, 3]);
    expect(rejected).toEqual([{ side: 'A', order, reason: 'path_too_long' }]);
  });

  it('un ordre pour une unité adverse est refusé', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [8, 8] })] });
    const { state: next, rejected } = resolveTurnWithEvents(state, {
      A: [{ type: 'move', unitId: 'b1', path: [[8, 7]] }],
    });
    expect(unitById(next, 'b1')?.pos).toEqual([8, 8]);
    expect(rejected[0]?.reason).toBe('not_owner');
  });

  it('seul le premier ordre d’une unité compte', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [8, 8] })] });
    const { state: next, rejected } = resolveTurnWithEvents(state, {
      A: [
        { type: 'move', unitId: 'a1', path: [[3, 4]] },
        { type: 'move', unitId: 'a1', path: [[4, 3]] },
      ],
    });
    expect(unitById(next, 'a1')?.pos).toEqual([3, 4]);
    expect(rejected[0]?.reason).toBe('duplicate');
  });

  it('une liste d’ordres qui n’est pas un tableau est rejetée en bloc', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [8, 8] })] });
    const { rejected } = resolveTurnWithEvents(state, { A: 'tout' as never });
    expect(rejected).toEqual([{ side: 'A', order: 'tout', reason: 'malformed' }]);
  });

  it('ne modifie jamais l’état reçu', () => {
    const state = deepFreeze(
      buildState({ A: [unit('a1', { at: [2, 2] })], B: [unit('b1', { at: [2, 5], hp: 30 })] }),
    );
    expect(() =>
      resolveTurn(state, {
        A: [{ type: 'shoot', unitId: 'a1', target: [2, 5] }],
        B: [{ type: 'move', unitId: 'b1', path: [[2, 4]] }],
      }),
    ).not.toThrow();
  });
});

describe('objectifs et fin de partie', () => {
  it('1 point par tour et par zone occupée seul ; une zone disputée ne rapporte rien', () => {
    const state = buildState({
      A: [unit('a1', { at: [0, 5] }), unit('a2', { at: [10, 5] })],
      B: [unit('b1', { at: [11, 6] })],
    });
    const { state: next, events } = resolveTurnWithEvents(state, {});
    expect(next.score).toEqual({ A: 1, B: 0 });
    expect(ofType(events, 'captured')).toEqual([{ type: 'captured', zone: 'A', side: 'A' }]);
    expect(viewFor(next, 'B').objectives.map((o) => o.controlledBy)).toEqual(['A', null]);
  });

  it('les deux zones rapportent 2 points', () => {
    const state = buildState({
      A: [unit('a1', { at: [0, 5] }), unit('a2', { at: [10, 5] })],
      B: [unit('b1', { at: [6, 0] })],
    });
    expect(resolveTurn(state, {}).score).toEqual({ A: 2, B: 0 });
  });

  it('le premier à 10 points gagne par objectifs', () => {
    const state = buildState(
      { A: [unit('a1', { at: [0, 5] })], B: [unit('b1', { at: [6, 0] })] },
      { score: { A: 9, B: 7 } },
    );
    expect(resolveTurn(state, {}).result).toEqual({
      status: 'finished',
      reason: 'objectives',
      winner: 'A',
    });
  });

  it('10 points des deux côtés au même tour : les PV cumulés départagent, sinon nul', () => {
    const units = (hpB: number) => ({
      A: [unit('a1', { at: [0, 5] })],
      B: [unit('b1', { at: [10, 5], hp: hpB })],
    });
    const score = { A: 9, B: 9 };
    expect(resolveTurn(buildState(units(60), { score }), {}).result).toEqual({
      status: 'finished',
      reason: 'objectives',
      winner: 'A',
    });
    expect(resolveTurn(buildState(units(100), { score }), {}).result).toEqual({
      status: 'finished',
      reason: 'draw',
    });
  });

  it('élimination : le camp qui garde des unités gagne', () => {
    const state = buildState({
      A: [unit('a1', { at: [2, 2] }), unit('a2', { at: [9, 9] })],
      B: [unit('b1', { at: [2, 4], hp: 10 })],
    });
    const next = resolveTurn(state, { A: [{ type: 'shoot', unitId: 'a1', target: [2, 4] }] });
    expect(next.result).toEqual({ status: 'finished', reason: 'elimination', winner: 'A' });
  });

  it('limite de tours : score, puis PV cumulés, sinon nul', () => {
    const at30 = (score: { A: number; B: number }, hpB = 100) =>
      buildState(
        { A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [8, 8], hp: hpB })] },
        { turn: RULES.maxTurns, score },
      );
    expect(resolveTurn(at30({ A: 3, B: 4 }), {}).result).toEqual({
      status: 'finished',
      reason: 'turn_limit',
      winner: 'B',
    });
    expect(resolveTurn(at30({ A: 4, B: 4 }, 90), {}).result).toEqual({
      status: 'finished',
      reason: 'turn_limit',
      winner: 'A',
    });
    expect(resolveTurn(at30({ A: 4, B: 4 }), {}).result).toEqual({
      status: 'finished',
      reason: 'draw',
    });
    const before = at30({ A: 0, B: 0 });
    expect(resolveTurn({ ...before, turn: RULES.maxTurns - 1 }, {}).result.status).toBe(
      'in_progress',
    );
  });

  it('abandon : l’adversaire gagne ; une partie terminée ne se résout plus', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [8, 8] })] });
    const over = forfeit(state, 'B');
    expect(over.result).toEqual({ status: 'finished', reason: 'forfeit', winner: 'A' });
    expect(() => resolveTurn(over, {})).toThrow(/terminée/);
    expect(() => forfeit(over, 'A')).toThrow(/terminée/);
  });

  it('un camp sans ordres tient toutes ses positions', () => {
    const state = buildState({ A: [unit('a1', { at: [3, 3] })], B: [unit('b1', { at: [8, 8] })] });
    const next = resolveTurn(state, { A: [{ type: 'hold', unitId: 'a1' }] });
    expect(next.units.map((u) => u.pos)).toEqual([
      [3, 3],
      [8, 8],
    ]);
    expect(next.turn).toBe(2);
  });
});
