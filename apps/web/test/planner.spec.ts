import { findPath, validateOrder, type Cell, type Order } from '@lineup/engine';
import { describe, expect, it } from 'vitest';
import { Planner, orderTarget, type Mode } from '../src/game/planner';
import { buildScene } from '../src/game/scene';
import { createMatchState, matchReducer } from '../src/game/match-state';
import { found, initialState, initialView, map, turnStart } from './fixtures';

const view = initialView('A');
const unit = (id: string) => {
  const u = view.myUnits.find((x) => x.id === id);
  if (!u) throw new Error(id);
  return u;
};

describe('Planner (aperçu des ordres, F10)', () => {
  it('rend le même verdict que le serveur sur toutes les cases, pour chaque unité et chaque mode', () => {
    const planner = new Planner(map, view);
    const server = initialState();
    const modes: Mode[] = ['move', 'shoot', 'ability'];
    let compared = 0;
    for (const u of view.myUnits) {
      for (const mode of modes) {
        for (let y = 0; y < map.height; y++) {
          for (let x = 0; x < map.width; x++) {
            const cell: Cell = [x, y];
            const preview = planner.orderAt(u, mode, cell);
            let order: Order;
            if (mode === 'move') {
              const path = findPath(map, u.pos, cell, 99) ?? [];
              order = { type: 'move', unitId: u.id, path };
            } else if (mode === 'shoot') order = { type: 'shoot', unitId: u.id, target: cell };
            else order = { type: 'ability', unitId: u.id, target: cell };
            const verdict = validateOrder(server, 'A', order);
            expect(preview.ok, `${u.id} ${mode} ${x},${y}`).toBe(verdict.ok);
            compared++;
          }
        }
      }
    }
    expect(compared).toBe(3 * 3 * 144);
  });

  it('explique pourquoi une case est refusée', () => {
    const planner = new Planner(map, view);
    const sentinel = unit('A-sentinel');
    expect(planner.orderAt(sentinel, 'move', [8, 2])).toEqual({
      ok: false,
      reason: 'path_too_long',
    });
    expect(planner.orderAt(sentinel, 'move', [2, 1])).toEqual({
      ok: false,
      reason: 'invalid_path',
    });
    expect(planner.orderAt(unit('A-scout'), 'shoot', [3, 0])).toMatchObject({
      ok: false,
      reason: 'out_of_range',
    });
  });

  it('refuse la capacité en recharge', () => {
    const scout = { ...unit('A-scout'), abilityReadyTurn: 3 };
    const recharging = {
      ...view,
      myUnits: view.myUnits.map((u) => (u.id === scout.id ? scout : u)),
    };
    const planner = new Planner(map, recharging);
    expect(planner.orderAt(scout, 'ability', [3, 8])).toEqual({ ok: false, reason: 'cooldown' });
    expect(planner.targets(scout, 'ability')).toEqual([]);
  });

  it('met en surbrillance les cases atteignables, sans la case de départ', () => {
    const planner = new Planner(map, view);
    const assault = unit('A-assault');
    const targets = planner.targets(assault, 'move');
    expect(targets.length).toBeGreaterThan(5);
    expect(targets).not.toContainEqual(assault.pos);
    expect(planner.targets(assault, 'move')).toBe(targets);
  });

  it('donne la case visée de chaque ordre', () => {
    expect(orderTarget({ type: 'hold', unitId: 'A-scout' })).toBeNull();
    expect(
      orderTarget({
        type: 'move',
        unitId: 'A-scout',
        path: [
          [3, 10],
          [3, 9],
        ],
      }),
    ).toEqual([3, 9]);
    expect(orderTarget({ type: 'ability', unitId: 'A-assault' })).toBeNull();
  });
});

describe('buildScene', () => {
  it('trace les ordres donnés et l’aperçu de la case survolée', () => {
    let match = createMatchState(found('A'), 0);
    match = matchReducer(match, { type: 'turnStart', payload: turnStart(view), receivedAt: 0 });
    const planner = new Planner(map, view);
    const sentinel = unit('A-sentinel');
    const smoke = planner.orderAt(sentinel, 'ability', [8, 7]);
    if (!smoke.ok) throw new Error(smoke.reason);
    match = matchReducer(match, { type: 'order', order: smoke.order });

    const scene = buildScene(match, planner, [6, 10], true);
    expect(scene?.orders).toEqual([
      expect.objectContaining({ unitId: 'A-sentinel', kind: 'smoke', target: [8, 7] }),
    ]);
    expect(scene?.orders[0]?.area).toHaveLength(4);
    expect(scene?.preview?.mark?.kind).toBe('move');
    expect(scene?.cursor).toEqual(match.cursor);

    const blocked = buildScene(match, planner, [2, 1], false);
    expect(blocked?.preview).toMatchObject({ mark: null, reason: 'invalid_path' });
    expect(blocked?.cursor).toBeNull();

    const locked = matchReducer(match, { type: 'lockedMine', turn: 1 });
    const frozen = buildScene(locked, planner, [6, 10], false);
    expect(frozen?.targets).toEqual([]);
    expect(frozen?.preview).toBeNull();
    expect(frozen?.orders).toHaveLength(1);
  });
});
