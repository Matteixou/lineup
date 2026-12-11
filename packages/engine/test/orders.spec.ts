import { describe, expect, it } from 'vitest';
import {
  UNIT_STATS,
  abilityArea,
  findPath,
  reachableCells,
  validateOrder,
  type RejectReason,
} from '../src';
import { buildState, drawMap, unit } from './helpers';

const map = drawMap(
  [
    '..........',
    '..........',
    '..........',
    '....#.....',
    '..........',
    '..........',
    '..........',
  ],
  [],
);
const state = buildState(
  {
    A: [
      unit('a-assault', { at: [2, 3] }),
      unit('a-scout', { at: [2, 5], cls: 'scout' }),
      unit('a-sentinel', { at: [6, 3], cls: 'sentinel', readyTurn: 5 }),
    ],
    B: [unit('b1', { at: [8, 5] })],
  },
  {
    map,
    turn: 2,
    effects: [{ kind: 'smoke', side: 'B', unitId: 'b1', cells: [[8, 2]], lastTurn: 3 }],
  },
);

const reasonOf = (order: unknown, side: 'A' | 'B' = 'A'): RejectReason | 'ok' => {
  const result = validateOrder(state, side, order);
  return result.ok ? 'ok' : result.reason;
};

describe('validation des ordres', () => {
  it.each<[string, unknown, RejectReason | 'ok']>([
    ['ordre nul', null, 'malformed'],
    ['tableau', [], 'malformed'],
    ['sans unitId', { type: 'hold' }, 'malformed'],
    ['type inconnu', { type: 'nuke', unitId: 'a-assault' }, 'malformed'],
    ['unité inconnue', { type: 'hold', unitId: 'ghost' }, 'unknown_unit'],
    ['unité adverse', { type: 'hold', unitId: 'b1' }, 'not_owner'],
    ['tenir', { type: 'hold', unitId: 'a-assault' }, 'ok'],
    [
      'trajet valide',
      {
        type: 'move',
        unitId: 'a-assault',
        path: [
          [2, 2],
          [3, 2],
          [4, 2],
        ],
      },
      'ok',
    ],
    ['trajet vide', { type: 'move', unitId: 'a-assault', path: [] }, 'invalid_path'],
    ['trajet non tableau', { type: 'move', unitId: 'a-assault', path: 'nord' }, 'invalid_path'],
    ['case non entière', { type: 'move', unitId: 'a-assault', path: [[2.5, 3]] }, 'invalid_path'],
    [
      'trajet trop long',
      {
        type: 'move',
        unitId: 'a-assault',
        path: [
          [2, 2],
          [2, 1],
          [2, 0],
          [3, 0],
        ],
      },
      'path_too_long',
    ],
    ['saut', { type: 'move', unitId: 'a-assault', path: [[4, 3]] }, 'invalid_path'],
    ['diagonale', { type: 'move', unitId: 'a-assault', path: [[3, 4]] }, 'invalid_path'],
    [
      'hors carte',
      {
        type: 'move',
        unitId: 'a-scout',
        path: [
          [2, 6],
          [2, 7],
        ],
      },
      'invalid_path',
    ],
    [
      'dans un mur',
      {
        type: 'move',
        unitId: 'a-assault',
        path: [
          [3, 3],
          [4, 3],
        ],
      },
      'invalid_path',
    ],
    ['tir valide à l’aveugle', { type: 'shoot', unitId: 'a-sentinel', target: [9, 6] }, 'ok'],
    ['tir sans cible', { type: 'shoot', unitId: 'a-assault' }, 'malformed'],
    ['tir hors carte', { type: 'shoot', unitId: 'a-assault', target: [-1, 3] }, 'invalid_target'],
    ['tir sur un mur', { type: 'shoot', unitId: 'a-assault', target: [4, 3] }, 'invalid_target'],
    ['tir sur sa case', { type: 'shoot', unitId: 'a-assault', target: [2, 3] }, 'out_of_range'],
    ['tir trop loin', { type: 'shoot', unitId: 'a-scout', target: [6, 5] }, 'out_of_range'],
    [
      'tir derrière un mur',
      { type: 'shoot', unitId: 'a-assault', target: [5, 3] },
      'no_line_of_sight',
    ],
    [
      'tir dans un fumigène',
      { type: 'shoot', unitId: 'a-sentinel', target: [8, 2] },
      'no_line_of_sight',
    ],
    ['capacité en recharge', { type: 'ability', unitId: 'a-sentinel', target: [6, 4] }, 'cooldown'],
    ['capacité sans cible', { type: 'ability', unitId: 'a-scout' }, 'malformed'],
    [
      'capacité hors carte',
      { type: 'ability', unitId: 'a-scout', target: [20, 0] },
      'invalid_target',
    ],
    ['sprint valide', { type: 'ability', unitId: 'a-assault', target: [2, 0] }, 'ok'],
    [
      'sprint sur sa case',
      { type: 'ability', unitId: 'a-assault', target: [2, 3] },
      'invalid_target',
    ],
    [
      'sprint dans un mur',
      { type: 'ability', unitId: 'a-assault', target: [4, 3] },
      'invalid_target',
    ],
    ['sprint trop loin', { type: 'ability', unitId: 'a-assault', target: [8, 3] }, 'unreachable'],
    ['révélation valide', { type: 'ability', unitId: 'a-scout', target: [8, 4] }, 'ok'],
    [
      'révélation trop loin',
      { type: 'ability', unitId: 'a-scout', target: [9, 6] },
      'out_of_range',
    ],
  ])('%s', (_label, order, expected) => {
    expect(reasonOf(order)).toBe(expected);
  });

  it('renvoie une copie propre de l’ordre, sans champ inconnu', () => {
    const result = validateOrder(state, 'A', {
      type: 'hold',
      unitId: 'a-assault',
      side: 'B',
      extra: 1,
    });
    expect(result).toMatchObject({ ok: true, order: { type: 'hold', unitId: 'a-assault' } });
    expect(result.ok && Object.keys(result.order)).toEqual(['type', 'unitId']);
  });

  it('Fumigène : portée mesurée jusqu’à la case la plus proche de la zone, pareil pour les deux camps', () => {
    const open = drawMap(
      Array.from({ length: 12 }, () => '.'.repeat(12)),
      [],
    );
    const at = (pos: [number, number], target: [number, number]) => {
      const s = buildState({ A: [unit('s', { at: pos, cls: 'sentinel' })] }, { map: open });
      return validateOrder(s, 'A', { type: 'ability', unitId: 's', target }).ok;
    };
    // Vers le bas (zone 6..7 × 7..8, case la plus proche à 5) et son image tournée, vers le haut.
    expect(at([6, 2], [6, 7])).toBe(true);
    expect(at([5, 9], [4, 3])).toBe(true);
    expect(at([6, 2], [6, 8])).toBe(false);
    expect(at([5, 9], [4, 2])).toBe(false);
  });

  it('Fumigène : zone 2×2 entièrement sur la carte et à portée', () => {
    const smokeState = buildState({ A: [unit('s', { at: [6, 3], cls: 'sentinel' })] }, { map });
    const check = (target: [number, number]) => {
      const r = validateOrder(smokeState, 'A', { type: 'ability', unitId: 's', target });
      return r.ok ? 'ok' : r.reason;
    };
    expect(check([7, 4])).toBe('ok');
    expect(check([9, 4])).toBe('invalid_target');
    expect(check([6, 6])).toBe('invalid_target');
    expect(check([0, 5])).toBe('out_of_range');
  });
});

describe('chemins', () => {
  it('findPath renvoie le plus court chemin en contournant les murs, ou null', () => {
    const path = findPath(state.map, [3, 3], [5, 3], 4);
    expect(path).toHaveLength(4);
    expect(path?.[path.length - 1]).toEqual([5, 3]);
    expect(findPath(state.map, [3, 3], [5, 3], 3)).toBeNull();
    expect(findPath(state.map, [3, 3], [4, 3], 9)).toBeNull();
    expect(findPath(state.map, [3, 3], [3, 3], 1)).toEqual([]);
    expect(findPath(state.map, [3, 3], [30, 3], 99)).toBeNull();
  });

  it('reachableCells donne les cases atteignables et leur distance de marche', () => {
    const reach = reachableCells(state.map, [0, 0], UNIT_STATS.sentinel.move);
    expect(reach.size).toBe(5);
    expect(reach.get(2)).toBe(2);
    expect(reach.has(0)).toBe(false);
  });

  it('abilityArea coupe les zones au bord de la carte', () => {
    expect(abilityArea(state.map, 'reveal', [0, 0])).toEqual([
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]);
    expect(abilityArea(state.map, 'smoke', [3, 3])).toHaveLength(4);
  });
});
