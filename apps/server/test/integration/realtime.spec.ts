/**
 * Temps réel de bout en bout (Socket.IO + Redis + PostgreSQL) : file d'attente (F06, F07),
 * verrouillage (F09, F11), timer, reconnexion (F14), abandon (F15), annulation au chargement.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { FAST_TIMINGS, matchedPair, startHarness, startedMatch, type Harness } from './harness';

let h: Harness;
afterEach(() => h.close());

const matchRow = (matchId: string) =>
  h.server.prisma.match.findUniqueOrThrow({ where: { id: matchId }, include: { players: true } });
const eloOf = async (userId: string) =>
  (await h.server.prisma.user.findUniqueOrThrow({ where: { id: userId } })).elo;

describe("file d'attente", () => {
  it('rejoindre, recevoir queue:status, quitter (F06, F07)', async () => {
    h = await startHarness();
    const p = await h.player();
    expect(await p.emit('queue:join', { ranked: true })).toEqual({
      ok: true,
      data: { position: 1, waitedMs: 0, eloRange: 100 },
    });
    expect(await p.emit('queue:join', { ranked: true })).toMatchObject({
      ok: false,
      error: { code: 'already_in_queue' },
    });
    const status = await p.waitFor('queue:status');
    expect(status).toMatchObject({ position: 1, eloRange: 100 });
    expect(status.waitedMs).toBeGreaterThanOrEqual(200);
    expect(await p.emit('queue:leave')).toEqual({ ok: true });
    expect(await p.emit('queue:leave')).toMatchObject({
      ok: false,
      error: { code: 'not_in_queue' },
    });
  });

  it('apparie deux joueurs : camps opposés, adversaire, carte (F06)', async () => {
    h = await startHarness();
    const { a, b, matchId } = await matchedPair(h);
    const forA = a.received('match:found')[0]!;
    const forB = b.received('match:found')[0]!;
    expect(forA).toMatchObject({
      matchId,
      side: 'A',
      ranked: true,
      opponent: { username: b.credentials.username, elo: 1000 },
    });
    expect(forB).toMatchObject({
      matchId,
      side: 'B',
      opponent: { username: a.credentials.username },
    });
    expect(forA.map.id).toBe('carrefour');
    const me = await a.request<{ activeMatchId: string }>('GET', '/me', { auth: true });
    expect(me.body.activeMatchId).toBe(matchId);
    expect(await a.emit('queue:join', { ranked: true })).toMatchObject({
      ok: false,
      error: { code: 'already_in_match' },
    });
  });

  it("n'apparie pas en classé deux comptes de même IP quand la règle est active", async () => {
    h = await startHarness({ rankedSameIpAllowed: false });
    const p1 = await h.player();
    const p2 = await h.player();
    await p1.emit('queue:join', { ranked: true });
    await p2.emit('queue:join', { ranked: true });
    await p1.waitFor('queue:status');
    await p1.waitFor('queue:status');
    expect(p1.received('match:found')).toHaveLength(0);
    // En non classé, la même IP est permise (« jouer contre soi-même dans deux onglets »).
    await p1.emit('queue:leave');
    await p2.emit('queue:leave');
    await p1.emit('queue:join', { ranked: false });
    await p2.emit('queue:join', { ranked: false });
    expect((await p1.waitFor('match:found')).ranked).toBe(false);
  });

  it('un joueur déconnecté sort de la file', async () => {
    h = await startHarness();
    const ghost = await h.player();
    await ghost.emit('queue:join', { ranked: true });
    ghost.disconnect();
    await expect.poll(() => h.server.redis.exists(`mm:joined:${ghost.userId!}`)).toBe(0);
  });
});

describe('déroulement des tours', () => {
  it('annule la partie si un client ne se déclare pas prêt à temps', async () => {
    h = await startHarness();
    const { a, b, matchId } = await matchedPair(h);
    await a.emit('match:ready', { matchId });
    const end = await b.waitFor('match:end');
    expect(end).toMatchObject({
      matchId,
      winner: null,
      reason: 'aborted',
      eloDelta: 0,
      replayId: null,
    });
    expect((await matchRow(matchId)).status).toBe('ABORTED');
    expect(await a.emit('queue:join', { ranked: true })).toMatchObject({ ok: true });
  });

  it("prévient l'adversaire du verrouillage, puis résout quand les deux ont validé (F09, F11)", async () => {
    h = await startHarness();
    const { a, b, matchId } = await startedMatch(h);
    const ack = await a.emit('turn:orders', {
      matchId,
      turn: 1,
      orders: [{ type: 'move', unitId: 'A-assault', path: [[5, 10]] }],
    });
    expect(ack).toEqual({ ok: true });
    expect(await b.waitFor('turn:opponent_locked')).toEqual({ matchId, turn: 1 });
    await b.emit('turn:orders', {
      matchId,
      turn: 1,
      orders: [{ type: 'hold', unitId: 'B-assault' }],
    });
    const resolved = await a.waitFor('turn:resolved');
    expect(resolved.turn).toBe(1);
    expect(resolved.view.myUnits.find((u) => u.id === 'A-assault')!.pos).toEqual([5, 10]);
    expect(await a.waitFor('turn:start')).toMatchObject({ matchId, turn: 2 });
  });

  it("à l'échéance, résout le tour même sans ordres : les unités tiennent la position", async () => {
    h = await startHarness();
    const { a, b, matchId } = await startedMatch(h);
    await a.emit('turn:orders', {
      matchId,
      turn: 1,
      orders: [{ type: 'move', unitId: 'A-scout', path: [[3, 10]] }],
    });
    const started = Date.now();
    const resolved = await b.waitFor('turn:resolved');
    expect(Date.now() - started).toBeGreaterThanOrEqual(FAST_TIMINGS.turnMs - 300);
    expect(resolved.view.myUnits.map((u) => u.pos)).toEqual([
      [6, 0],
      [8, 0],
      [3, 0],
    ]);
    const turn2 = await b.waitFor('turn:start');
    expect(turn2.turn).toBe(2);
    expect(turn2.deadline - Date.now()).toBeGreaterThan(FAST_TIMINGS.turnMs - 500);
  });
});

describe('déconnexion, reprise et abandon', () => {
  it('reprend la partie après une déconnexion courte, avec la vue courante (F14)', async () => {
    h = await startHarness({ timings: { ...FAST_TIMINGS, graceMs: 5_000, turnMs: 5_000 } });
    const { a, b, matchId } = await startedMatch(h);
    b.disconnect();
    expect(await a.waitFor('match:opponent_disconnected')).toEqual({ matchId, graceMs: 5_000 });

    // Nouvelle connexion avec un jeton rafraîchi, comme après un rechargement de page.
    const refreshed = await b.request<{ accessToken: string }>('POST', '/auth/refresh', {
      cookie: true,
    });
    b.accessToken = refreshed.body.accessToken;
    await b.connect();
    const resumed = await b.emit('match:resume', { matchId });
    expect(resumed).toMatchObject({
      ok: true,
      data: {
        matchId,
        side: 'B',
        phase: 'planning',
        turn: 1,
        locked: { mine: false, opponent: false },
      },
    });
    expect(await a.waitFor('match:opponent_reconnected')).toEqual({ matchId });

    await a.emit('turn:orders', { matchId, turn: 1, orders: [] });
    await b.emit('turn:orders', { matchId, turn: 1, orders: [] });
    expect((await b.waitFor('turn:resolved')).turn).toBe(1);
  });

  it("au-delà du délai de grâce, l'absent perd la partie, et l'ELO change une seule fois", async () => {
    h = await startHarness({ timings: { ...FAST_TIMINGS, turnMs: 10_000 } });
    const { a, b, matchId } = await startedMatch(h);
    b.disconnect();
    const end = await a.waitFor('match:end');
    expect(end).toMatchObject({
      matchId,
      winner: 'A',
      reason: 'forfeit',
      eloDelta: 16,
      replayId: matchId,
    });
    const row = await matchRow(matchId);
    expect(row).toMatchObject({ status: 'FINISHED', endReason: 'FORFEIT', winnerId: a.userId });
    expect(await eloOf(a.userId!)).toBe(1016);
    expect(await eloOf(b.userId!)).toBe(984);
    expect(
      await h.server.redis.exists(`match:${matchId}:state`, `user:${a.userId!}:active_match`),
    ).toBe(0);
  });

  it("l'abandon termine la partie pour les deux joueurs (F15)", async () => {
    h = await startHarness();
    const { a, b, matchId } = await startedMatch(h);
    expect(await b.emit('match:forfeit', { matchId })).toEqual({ ok: true });
    expect(await a.waitFor('match:end')).toMatchObject({
      winner: 'A',
      reason: 'forfeit',
      eloDelta: 16,
    });
    expect(await b.waitFor('match:end')).toMatchObject({
      winner: 'A',
      reason: 'forfeit',
      eloDelta: -16,
    });
    expect(await b.emit('match:forfeit', { matchId })).toMatchObject({
      ok: false,
      error: { code: 'not_in_match' },
    });
  });

  it('un abandon simultané aux derniers ordres ne termine la partie et ne compte l’ELO qu’une fois', async () => {
    h = await startHarness();
    const { a, b, matchId } = await startedMatch(h);
    await Promise.all([
      a.emit('turn:orders', { matchId, turn: 1, orders: [] }),
      b.emit('turn:orders', { matchId, turn: 1, orders: [] }),
      a.emit('match:forfeit', { matchId }),
      b.emit('match:forfeit', { matchId }),
    ]);
    const end = await a.waitFor('match:end');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(a.received('match:end')).toHaveLength(1);
    expect(b.received('match:end')).toHaveLength(1);
    const delta = end.eloDelta;
    expect(Math.abs(delta)).toBe(16);
    expect(await eloOf(a.userId!)).toBe(1000 + delta);
    expect(await eloOf(b.userId!)).toBe(1000 - delta);
  });

  it('supprimer son compte en pleine partie la donne perdue', async () => {
    h = await startHarness();
    const { a, b, matchId } = await startedMatch(h);
    expect((await b.request('DELETE', '/me', { auth: true })).status).toBe(204);
    expect(await a.waitFor('match:end')).toMatchObject({ matchId, winner: 'A', reason: 'forfeit' });
  });
});
