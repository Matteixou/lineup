/**
 * Un test par ligne du tableau des menaces (cahier des charges, section 8), côté temps réel.
 * Les menaces REST (force brute, vol et réutilisation de jeton, injection) sont dans rest.spec.ts ;
 * la fuite d'unités invisibles sur une partie entière est dans game.spec.ts.
 */
import { MAX_MESSAGE_BYTES } from '@lineup/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { ScriptClient } from '../../scripts/script-client';
import { startHarness, startedMatch, type Harness } from './harness';

let h: Harness;
afterEach(() => h.close());

describe('menaces temps réel', () => {
  it('lecture du brouillard : au tour 1, aucune unité ennemie (hors de vue) n’est envoyée', async () => {
    h = await startHarness();
    const { a } = await startedMatch(h);
    const start = a.received('turn:start')[0]!;
    expect(start.view.visibleEnemies).toEqual([]);
    expect(JSON.stringify(a.packets)).not.toMatch(/"B-(assault|scout|sentinel)"/);
  });

  it('ordre illégal : refusé par le moteur, remplacé par « tenir », journalisé', async () => {
    h = await startHarness();
    const { a, b, matchId } = await startedMatch(h);
    const tooFar = {
      type: 'move',
      unitId: 'A-assault',
      path: [
        [4, 11],
        [4, 10],
        [4, 9],
        [4, 8],
        [4, 7],
      ],
    } as const;
    const throughWall = { type: 'shoot', unitId: 'A-sentinel', target: [10, 9] } as const; // mur en (9, 10)
    await a.emit('turn:orders', { matchId, turn: 1, orders: [tooFar, throughWall] });
    await b.emit('turn:orders', { matchId, turn: 1, orders: [] });
    const resolved = await a.waitFor('turn:resolved');
    expect(resolved.rejected.map((r) => r.reason)).toEqual(['path_too_long', 'no_line_of_sight']);
    expect(resolved.view.myUnits.find((u) => u.id === 'A-assault')!.pos).toEqual([5, 11]);
    expect((await b.waitFor('turn:resolved')).rejected).toEqual([]);
    expect(h.logs.filter((l) => l.msg.includes('ordre refusé')).map((l) => l.reason)).toEqual([
      'path_too_long',
      'no_line_of_sight',
    ]);
    // Une forme invalide (trajet de 10 cases) est refusée dès la réception.
    const path = Array.from({ length: 10 }, (_, i) => [5, 10 - i]);
    expect(
      await a.emit('turn:orders', {
        matchId,
        turn: 2,
        orders: [{ type: 'move', unitId: 'A-assault', path }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'invalid_payload' } });
  });

  it("ordre pour le compte de l'adversaire : le camp vient de la session, l'unité adverse ne bouge pas", async () => {
    h = await startHarness();
    const { a, b, matchId } = await startedMatch(h);
    await a.emit('turn:orders', {
      matchId,
      turn: 1,
      orders: [{ type: 'move', unitId: 'B-assault', path: [[6, 1]] }],
    });
    await b.emit('turn:orders', { matchId, turn: 1, orders: [] });
    expect((await a.waitFor('turn:resolved')).rejected).toEqual([
      { order: { type: 'move', unitId: 'B-assault', path: [[6, 1]] }, reason: 'not_owner' },
    ]);
    const bView = (await b.waitFor('turn:resolved')).view;
    expect(bView.myUnits.find((u) => u.id === 'B-assault')!.pos).toEqual([6, 0]);

    // Un tiers ne peut agir sur une partie qui n'est pas la sienne.
    const intruder = await h.player('eve');
    expect(await intruder.emit('turn:orders', { matchId, turn: 2, orders: [] })).toMatchObject({
      ok: false,
      error: { code: 'not_in_match' },
    });
    expect(await intruder.emit('match:forfeit', { matchId })).toMatchObject({
      ok: false,
      error: { code: 'not_in_match' },
    });
  });

  it('ordre hors délai ou rejoué : une seule soumission par tour, numéro de tour vérifié', async () => {
    h = await startHarness();
    const { a, b, matchId } = await startedMatch(h);
    expect(await a.emit('turn:orders', { matchId, turn: 2, orders: [] })).toMatchObject({
      ok: false,
      error: { code: 'wrong_turn' },
    });
    expect(await a.emit('turn:orders', { matchId, turn: 1, orders: [] })).toEqual({ ok: true });
    expect(await a.emit('turn:orders', { matchId, turn: 1, orders: [] })).toMatchObject({
      ok: false,
      error: { code: 'already_submitted' },
    });
    await b.emit('turn:orders', { matchId, turn: 1, orders: [] });
    await a.waitFor('turn:resolved');
    expect(await b.emit('turn:orders', { matchId, turn: 1, orders: [] })).toMatchObject({
      ok: false,
      error: { code: 'wrong_turn' },
    });
  });

  it("lecture des ordres adverses : l'adversaire apprend seulement que les ordres sont validés", async () => {
    h = await startHarness();
    const { a, b, matchId } = await startedMatch(h);
    const before = b.packets.length;
    await a.emit('turn:orders', {
      matchId,
      turn: 1,
      orders: [{ type: 'move', unitId: 'A-assault', path: [[5, 10]] }],
    });
    await b.waitFor('turn:opponent_locked');
    const leaked = b.packets.slice(before);
    expect(leaked).toEqual([{ event: 'turn:opponent_locked', payload: { matchId, turn: 1 } }]);
  });

  it('inondation : au-delà de 10 messages par seconde, le socket est coupé', async () => {
    h = await startHarness();
    const p = await h.player();
    const closed = new Promise<string>((resolve) => p.socket!.once('disconnect', resolve));
    for (let i = 0; i < 15; i++) p.socket!.emit('queue:leave', null, () => undefined);
    expect(await closed).toBe('io server disconnect');
  });

  it('message trop gros (> 16 Ko) : la connexion est fermée', async () => {
    h = await startHarness();
    const p = await h.player();
    const closed = new Promise<string>((resolve) => p.socket!.once('disconnect', resolve));
    p.socket!.emit(
      'queue:join',
      { ranked: true, pad: 'x'.repeat(MAX_MESSAGE_BYTES + 1024) },
      () => undefined,
    );
    expect(await closed).toBe('transport close');
  });

  it('injection : champs inconnus et identifiants mal formés sont refusés par Zod', async () => {
    h = await startHarness();
    const p = await h.player();
    for (const [event, payload] of [
      ['queue:join', { ranked: true, side: 'B' }],
      ['queue:join', { ranked: "true' OR 1=1" }],
      ['turn:orders', { matchId: '1; DROP TABLE users', turn: 1, orders: [] }],
      ['match:resume', { matchId: { $ne: null } }],
    ] as const) {
      expect(await p.emit(event, payload), `${event} ${JSON.stringify(payload)}`).toMatchObject({
        ok: false,
        error: { code: 'invalid_payload' },
      });
    }
  });

  it('connexion WebSocket refusée sans jeton, avec un jeton falsifié ou celui d’un compte supprimé', async () => {
    h = await startHarness();
    const anonymous = h.client();
    await expect(anonymous.connect()).rejects.toThrow('unauthorized');
    const p = await h.client().signUp();
    const token = p.accessToken!;
    p.accessToken = `${token.slice(0, -4)}AAAA`;
    await expect(p.connect()).rejects.toThrow('unauthorized');
    p.accessToken = token;
    await p.request('DELETE', '/me', { auth: true });
    await expect(new ScriptClient(h.url, p.credentials).connect()).rejects.toThrow('unauthorized');
    await expect(p.connect()).rejects.toThrow('unauthorized');
  });
});
