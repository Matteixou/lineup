/**
 * NF07 : un redémarrage du serveur ne perd pas les parties en cours. Un second serveur reprend sur
 * le même Redis et la même base, comme après un déploiement.
 */
import { Redis } from 'ioredis';
import { afterEach, describe, expect, inject, it } from 'vitest';
import type { LiveMatch } from '../../src/domain/ports';
import { startHarness, startedMatch, type Harness } from './harness';

const TIMINGS = { readyMs: 1_500, turnMs: 10_000, graceMs: 3_000 };

let h: Harness;
afterEach(() => h.close());

async function liveState(matchId: string): Promise<LiveMatch> {
  const redis = new Redis(inject('redisUrl'));
  try {
    const raw = await redis.get(`match:${matchId}:state`);
    if (raw === null) throw new Error('partie absente de Redis');
    return JSON.parse(raw) as LiveMatch;
  } finally {
    redis.disconnect();
  }
}

const matchRow = (matchId: string) =>
  h.server.prisma.match.findUniqueOrThrow({ where: { id: matchId } });

describe('redémarrage du serveur (NF07)', () => {
  it('les deux joueurs reprennent la partie : ordres déjà validés, tour suivant, aucun perdant', async () => {
    h = await startHarness({ timings: TIMINGS });
    const { a, b, matchId } = await startedMatch(h);
    expect(await a.emit('turn:orders', { matchId, turn: 1, orders: [] })).toEqual({ ok: true });

    const first = h;
    await first.close();
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Les sockets fermés par l'arrêt ne comptent pas comme des départs de joueurs : rien n'est
    // écrit, et aucun traitement ne bute sur une base déjà fermée.
    expect((await liveState(matchId)).disconnectedAt).toEqual({ A: null, B: null });
    expect(first.logs.filter((line) => line.level >= 50)).toEqual([]);

    h = await startHarness({ timings: TIMINGS }, { keepRedis: true });
    expect(h.logs).toContainEqual(expect.objectContaining({ recovered: 1 }));
    const a2 = await h.rejoin(a);
    expect(await a2.emit('match:resume', { matchId })).toMatchObject({
      ok: true,
      data: {
        matchId,
        side: 'A',
        phase: 'planning',
        turn: 1,
        locked: { mine: true, opponent: false },
      },
    });
    const b2 = await h.rejoin(b);
    expect(await b2.emit('match:resume', { matchId })).toMatchObject({
      ok: true,
      data: { side: 'B', turn: 1, locked: { mine: false, opponent: true } },
    });
    expect(await a2.waitFor('match:opponent_reconnected')).toEqual({ matchId });

    expect(await b2.emit('turn:orders', { matchId, turn: 1, orders: [] })).toEqual({ ok: true });
    expect((await a2.waitFor('turn:resolved')).turn).toBe(1);
    expect((await b2.waitFor('turn:start')).turn).toBe(2);
    expect(await matchRow(matchId)).toMatchObject({ status: 'IN_PROGRESS', turnsPlayed: 1 });

    // Les délais de grâce ouverts au démarrage se sont refermés au retour des joueurs.
    await new Promise((resolve) => setTimeout(resolve, TIMINGS.graceMs + 500));
    expect([...a2.received('match:end'), ...b2.received('match:end')]).toEqual([]);
  });

  it("si personne ne revient, la partie est annulée sans toucher à l'ELO", async () => {
    h = await startHarness({ timings: TIMINGS });
    const { a, b, matchId } = await startedMatch(h);
    await h.close();

    h = await startHarness({ timings: TIMINGS }, { keepRedis: true });
    await expect
      .poll(async () => (await matchRow(matchId)).status, { timeout: 10_000, interval: 200 })
      .toBe('ABORTED');
    const users = await h.server.prisma.user.findMany({
      where: { id: { in: [a.userId!, b.userId!] } },
    });
    expect(users.map((u) => u.elo)).toEqual([1000, 1000]);
    expect(await h.server.redis.exists(`match:${matchId}:state`)).toBe(0);
  });

  it("vide la file d'attente héritée : ses joueurs ne sont plus connectés", async () => {
    h = await startHarness();
    const p = await h.player();
    expect(await p.emit('queue:join', { ranked: true })).toMatchObject({ ok: true });
    await h.close();

    h = await startHarness({}, { keepRedis: true });
    expect(await h.server.redis.exists(`mm:joined:${p.userId!}`)).toBe(0);
    const back = await h.rejoin(p);
    expect(await back.emit('queue:join', { ranked: true })).toMatchObject({
      ok: true,
      data: { position: 1 },
    });
  });
});
