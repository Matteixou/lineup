import type { MatchSnapshot } from '@lineup/protocol';
import { describe, expect, it } from 'vitest';
import {
  createMatchState,
  matchReducer,
  ordersToSend,
  secondsLeft,
  stateFromSnapshot,
  type MatchState,
} from '../src/game/match-state';
import { found, initialView, map, resolved, turnStart } from './fixtures';

function planning(side: 'A' | 'B' = 'A'): MatchState {
  const start = createMatchState(found(side), 1_200);
  return matchReducer(start, {
    type: 'turnStart',
    payload: turnStart(initialView(side)),
    receivedAt: 1_500,
  });
}

describe('matchReducer', () => {
  it('démarre en chargement et mesure le décalage avec l’horloge du serveur', () => {
    const state = createMatchState(found('A', { serverNow: 5_000 }), 4_000);
    expect(state.phase).toBe('loading');
    expect(state.clockOffset).toBe(1_000);
    expect(state.ready).toBe(false);
    expect(matchReducer(state, { type: 'readyAcked' }).ready).toBe(true);
  });

  it('un tour qui commence sélectionne la première unité et place le curseur sur elle', () => {
    const state = planning();
    expect(state.phase).toBe('planning');
    expect(state.turn).toBe(1);
    expect(state.selected).toBe('A-assault');
    expect(state.cursor).toEqual(map.spawns.A.assault);
    expect(state.deadline).toBe(31_000);
    expect(state.clockOffset).toBe(1_000 - 1_500);
  });

  it('donne, remplace et retire les ordres tant qu’ils ne sont pas validés', () => {
    let state = planning();
    state = matchReducer(state, {
      type: 'order',
      order: { type: 'shoot', unitId: 'A-assault', target: [5, 8] },
    });
    state = matchReducer(state, {
      type: 'order',
      order: { type: 'shoot', unitId: 'A-assault', target: [5, 7] },
    });
    expect(Object.values(state.orders)).toEqual([
      { type: 'shoot', unitId: 'A-assault', target: [5, 7] },
    ]);
    expect(matchReducer(state, { type: 'clearOrder', unitId: 'A-assault' }).orders).toEqual({});

    const locked = matchReducer(state, { type: 'lockedMine', turn: 1 });
    expect(matchReducer(locked, { type: 'clearOrder', unitId: 'A-assault' }).orders).toEqual(
      state.orders,
    );
  });

  it('ignore l’acquittement des ordres d’un tour déjà passé', () => {
    // Le second joueur valide : le serveur résout aussitôt et peut envoyer le tour suivant
    // avant l'acquittement. Le nouveau tour ne doit pas apparaître comme déjà validé.
    let state = planning();
    state = matchReducer(state, {
      type: 'turnStart',
      payload: turnStart({ ...initialView('A'), turn: 2 }),
      receivedAt: 1_500,
    });
    state = matchReducer(state, { type: 'lockedMine', turn: 1 });
    expect(state.turn).toBe(2);
    expect(state.locked.mine).toBe(false);
    expect(matchReducer(state, { type: 'lockedMine', turn: 2 }).locked.mine).toBe(true);
  });

  it('garde les messages reçus pendant l’animation et les applique ensuite', () => {
    const before = planning();
    const next = { ...initialView('A'), turn: 2 };
    let state = matchReducer(before, { type: 'resolved', payload: resolved(next) });
    expect(state.phase).toBe('resolving');
    expect(state.animation?.before).toBe(before.view);
    expect(state.view).toBe(before.view);

    state = matchReducer(state, {
      type: 'turnStart',
      payload: turnStart(next, { deadline: 61_000 }),
      receivedAt: 31_000,
    });
    state = matchReducer(state, { type: 'opponentLocked', payload: { matchId: 'm1', turn: 2 } });
    expect(state.phase).toBe('resolving');
    expect(state.pending).toHaveLength(2);

    state = matchReducer(state, { type: 'animationDone' });
    expect(state.animation).toBeNull();
    expect(state.pending).toEqual([]);
    expect(state.phase).toBe('planning');
    expect(state.turn).toBe(2);
    expect(state.view).toBe(next);
    expect(state.locked).toEqual({ mine: false, opponent: true });
  });

  it('montre la fin seulement après l’animation du dernier tour', () => {
    let state = matchReducer(planning(), {
      type: 'resolved',
      payload: resolved({ ...initialView('A'), turn: 2 }),
    });
    state = matchReducer(state, {
      type: 'end',
      payload: {
        matchId: 'm1',
        winner: 'A',
        reason: 'objectives',
        eloDelta: 0,
        score: { A: 10, B: 3 },
        replayId: 'r1',
      },
    });
    expect(state.end).toBeNull();
    state = matchReducer(state, { type: 'animationDone' });
    expect(state.phase).toBe('ended');
    expect(state.end?.winner).toBe('A');
    expect(state.view?.score).toEqual({ A: 10, B: 3 });
  });

  it('les flèches suivent l’écran : le camp B voit le plateau tourné', () => {
    let a = planning('A');
    a = matchReducer(a, { type: 'cursor', cell: [5, 5] });
    expect(matchReducer(a, { type: 'cursorBy', dx: 0, dy: -1 }).cursor).toEqual([5, 4]);

    let b = planning('B');
    b = matchReducer(b, { type: 'cursor', cell: [5, 5] });
    expect(matchReducer(b, { type: 'cursorBy', dx: 0, dy: -1 }).cursor).toEqual([5, 6]);
    expect(matchReducer(b, { type: 'cursorBy', dx: 1, dy: 0 }).cursor).toEqual([4, 5]);

    b = matchReducer(b, { type: 'cursor', cell: [11, 11] });
    expect(matchReducer(b, { type: 'cursorBy', dx: -1, dy: 0 }).cursor).toEqual([11, 11]);
  });

  it('ignore la validation de l’adversaire d’un autre tour', () => {
    const state = planning();
    const next = matchReducer(state, {
      type: 'opponentLocked',
      payload: { matchId: 'm1', turn: 5 },
    });
    expect(next.locked.opponent).toBe(false);
  });
});

describe('reprise après reconnexion (F14)', () => {
  function snapshot(over: Partial<MatchSnapshot> = {}): MatchSnapshot {
    return {
      matchId: 'm1',
      side: 'A',
      ranked: true,
      phase: 'planning',
      turn: 1,
      deadline: 31_000,
      serverNow: 2_000,
      view: initialView('A'),
      map,
      opponent: { username: 'adversaire', elo: 1000 },
      ready: true,
      locked: { mine: true, opponent: false },
      ...over,
    };
  }

  it('reprend la planification sans animation et garde les ordres déjà validés', () => {
    const before = matchReducer(planning(), {
      type: 'order',
      order: { type: 'hold', unitId: 'A-scout' },
    });
    const state = stateFromSnapshot(snapshot(), 2_500, before);
    expect(state.phase).toBe('planning');
    expect(state.animation).toBeNull();
    expect(state.locked.mine).toBe(true);
    expect(state.orders).toEqual(before.orders);
    expect(state.clockOffset).toBe(-500);
  });

  it('attend encore match:ready si la partie n’a pas commencé', () => {
    const state = stateFromSnapshot(snapshot({ phase: 'waiting_ready', ready: false }), 0, null);
    expect(state.phase).toBe('loading');
    expect(state.ready).toBe(false);
  });
});

describe('outils', () => {
  it('calcule le temps restant avec l’horloge du serveur', () => {
    expect(secondsLeft({ deadline: 31_000, clockOffset: 1_000 }, 10_000)).toBe(20);
    expect(secondsLeft({ deadline: 31_000, clockOffset: 0 }, 40_000)).toBe(0);
    expect(secondsLeft({ deadline: null, clockOffset: 0 }, 0)).toBeNull();
  });

  it('n’envoie que les ordres des unités encore en vie', () => {
    let state = planning();
    state = matchReducer(state, { type: 'order', order: { type: 'hold', unitId: 'A-scout' } });
    const view = state.view;
    if (!view) throw new Error('vue attendue');
    state = {
      ...state,
      view: { ...view, myUnits: view.myUnits.filter((u) => u.id !== 'A-scout') },
    };
    expect(ordersToSend(state)).toEqual([]);
  });
});
