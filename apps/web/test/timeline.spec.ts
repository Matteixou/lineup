import type { TurnEvent } from '@lineup/engine';
import { describe, expect, it } from 'vitest';
import { buildTimeline, describeEvent } from '../src/game/timeline';
import { displayCell, fromScreen, toScreen, unitClassOf, unitLabel } from '../src/game/units';
import { map } from './fixtures';

const moved: TurnEvent = {
  type: 'moved',
  side: 'A',
  unitId: 'A-scout',
  from: [3, 11],
  to: [3, 9],
  path: [
    [3, 10],
    [3, 9],
  ],
};
const shot: TurnEvent = {
  type: 'shot',
  side: 'B',
  unitId: 'B-sentinel',
  from: [3, 0],
  target: [3, 6],
  hit: true,
};
const damaged: TurnEvent = {
  type: 'damaged',
  side: 'A',
  unitId: 'A-scout',
  at: [3, 6],
  amount: 40,
  hp: 40,
  covered: false,
};
const killed: TurnEvent = { type: 'killed', side: 'B', unitId: 'B-sentinel', at: [3, 0] };
const smoke: TurnEvent = {
  type: 'ability',
  ability: 'smoke',
  side: 'B',
  unitId: null,
  from: null,
  target: [5, 5],
  cells: [
    [5, 5],
    [6, 5],
    [5, 6],
    [6, 6],
  ],
};

describe('buildTimeline (F12)', () => {
  it('suit l’ordre de la résolution et retire les étapes vides', () => {
    const blockedMove: TurnEvent = {
      type: 'blocked',
      side: 'A',
      unitId: 'A-assault',
      action: 'move',
      at: [5, 11],
      target: [5, 10],
    };
    const blockedShot: TurnEvent = { ...blockedMove, action: 'shoot', unitId: 'A-sentinel' };
    const steps = buildTimeline([killed, damaged, shot, blockedShot, moved, blockedMove, smoke]);
    expect(steps.map((s) => s.kind)).toEqual(['abilities', 'moves', 'shots', 'damage', 'deaths']);
    expect(steps[1]?.events).toEqual([moved, blockedMove]);
    expect(steps[2]?.events).toEqual([shot, blockedShot]);
    expect(buildTimeline([])).toEqual([]);
  });
});

describe('describeEvent', () => {
  it('décrit les événements sans accord de genre, du point de vue du joueur', () => {
    expect(describeEvent(map, 'A', moved)).toBe('Votre Éclaireur : déplacement en (4, 10).');
    expect(describeEvent(map, 'A', killed)).toBe('Hors de combat : Sentinelle ennemie.');
    expect(describeEvent(map, 'A', damaged)).toBe('Votre Éclaireur : −40 PV, reste 40.');
    expect(describeEvent(map, 'A', shot)).toBe('Sentinelle ennemie : tir en (4, 7), touché.');
    expect(describeEvent(map, 'A', smoke)).toBe('Fumigène ennemi en (6, 6).');
    expect(describeEvent(map, 'A', { type: 'captured', zone: 'A', side: 'B' })).toBe(
      'Zone A : +1 point pour l’adversaire.',
    );
  });

  it('cache le résultat d’un tir sur une case invisible et signale une sortie du brouillard', () => {
    const hidden: TurnEvent = { ...shot, hit: undefined };
    expect(describeEvent(map, 'A', hidden)).toBe('Sentinelle ennemie : tir en (4, 7).');
    const fromFog: TurnEvent = {
      type: 'moved',
      side: 'B',
      unitId: 'B-scout',
      from: null,
      to: [8, 4],
      path: [[8, 4]],
    };
    expect(describeEvent(map, 'A', fromFog)).toBe(
      'Éclaireur ennemi : sort du brouillard en (9, 5).',
    );
  });

  it('donne les coordonnées dans le repère de l’écran du camp B', () => {
    expect(describeEvent(map, 'B', moved)).toBe('Éclaireur ennemi : déplacement en (9, 3).');
  });
});

describe('unités et repère de l’écran', () => {
  it('lit la classe et le camp dans l’identifiant', () => {
    expect(unitClassOf('B-sentinel')).toBe('sentinel');
    expect(unitClassOf('B-tank')).toBeNull();
    expect(unitLabel('A-assault', 'A')).toBe('Votre Assaut');
    expect(unitLabel('A-assault', 'B')).toBe('Assaut ennemi');
    expect(unitLabel(null, 'B')).toBe('Unité ennemie');
  });

  it('tourne le plateau de 180° pour le camp B, et la rotation est sa propre inverse', () => {
    expect(toScreen(map, 'A', [2, 3])).toEqual([2, 3]);
    expect(toScreen(map, 'B', [2, 3])).toEqual([9, 8]);
    expect(fromScreen(map, 'B', toScreen(map, 'B', [2, 3]))).toEqual([2, 3]);
    expect(displayCell(map, 'B', [11, 11])).toEqual({ x: 1, y: 1 });
  });
});
