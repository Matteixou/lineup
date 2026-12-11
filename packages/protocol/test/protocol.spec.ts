import { describe, expect, it } from 'vitest';
import { Order, TurnOrdersMessage, parseClientEvent } from '../src';

const matchId = '7f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';

describe('Order', () => {
  it.each([
    { type: 'move', unitId: 'A-assault', path: [[1, 2]] },
    { type: 'shoot', unitId: 'A-scout', target: [4, 4] },
    { type: 'ability', unitId: 'A-sentinel', target: [3, 3] },
    { type: 'ability', unitId: 'A-scout' },
    { type: 'hold', unitId: 'A-assault' },
  ])('accepte %j', (order) => {
    expect(Order.safeParse(order).success).toBe(true);
  });

  it.each([
    ['type inconnu', { type: 'nuke', unitId: 'x' }],
    ['trajet vide', { type: 'move', unitId: 'x', path: [] }],
    ['trajet de plus de 6 cases', { type: 'move', unitId: 'x', path: Array(7).fill([1, 1]) }],
    ['case négative', { type: 'shoot', unitId: 'x', target: [-1, 0] }],
    ['case non entière', { type: 'shoot', unitId: 'x', target: [1.5, 0] }],
    ['case à 3 coordonnées', { type: 'shoot', unitId: 'x', target: [1, 2, 3] }],
    ['identifiant trop long', { type: 'hold', unitId: 'x'.repeat(33) }],
  ])('refuse : %s', (_label, order) => {
    expect(Order.safeParse(order).success).toBe(false);
  });
});

describe('turn:orders', () => {
  it('accepte au plus 3 ordres et refuse les champs inconnus (dont le camp)', () => {
    const hold = { type: 'hold', unitId: 'A-assault' };
    expect(TurnOrdersMessage.safeParse({ matchId, turn: 1, orders: [hold] }).success).toBe(true);
    expect(
      TurnOrdersMessage.safeParse({ matchId, turn: 1, orders: Array(4).fill(hold) }).success,
    ).toBe(false);
    expect(TurnOrdersMessage.safeParse({ matchId, turn: 1, orders: [], side: 'B' }).success).toBe(
      false,
    );
    expect(
      TurnOrdersMessage.safeParse({ matchId: 'pas-un-uuid', turn: 1, orders: [] }).success,
    ).toBe(false);
  });
});

describe('parseClientEvent', () => {
  it('renvoie les données validées ou un acquittement d’erreur', () => {
    expect(parseClientEvent('queue:join', { ranked: true })).toEqual({
      ok: true,
      data: { ranked: true },
    });
    expect(parseClientEvent('queue:leave', undefined)).toEqual({ ok: true, data: undefined });
    const bad = parseClientEvent('match:forfeit', { matchId: 42 });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.ack).toMatchObject({ ok: false, error: { code: 'invalid_payload' } });
  });
});
