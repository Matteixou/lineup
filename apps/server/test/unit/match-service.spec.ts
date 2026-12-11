import {
  createInitialState,
  resolveTurn,
  stateHash,
  type GameMap,
  type Order,
} from '@lineup/engine';
import { describe, expect, it } from 'vitest';
import carrefourJson from '../../../../maps/carrefour.json' with { type: 'json' };
import { KeyedMutex } from '../../src/adapters/system/system';
import { DomainError } from '../../src/domain/errors';
import { MatchService } from '../../src/domain/match-service';
import type { QueueEntry } from '../../src/domain/ports';
import {
  FakeClock,
  ManualScheduler,
  MemoryLiveMatchStore,
  MemoryMatchRepository,
  RecordingLogger,
  RecordingNotifier,
  fakeCrypto,
} from './fakes';

const carrefour = carrefourJson as unknown as GameMap;
const TIMINGS = { readyMs: 10_000, turnMs: 30_000, graceMs: 60_000 };

function setup({ ranked = true } = {}) {
  const clock = new FakeClock();
  const scheduler = new ManualScheduler(clock);
  const live = new MemoryLiveMatchStore();
  const repo = new MemoryMatchRepository();
  const notifier = new RecordingNotifier();
  const logger = new RecordingLogger();
  const build = () =>
    new MatchService({
      live,
      matches: repo,
      clock,
      scheduler,
      locks: new KeyedMutex(),
      crypto: fakeCrypto(),
      notifier,
      logger,
      map: carrefour,
      timings: TIMINGS,
    });
  const entry = (userId: string, elo = 1000): QueueEntry => ({
    userId,
    username: userId,
    elo,
    ranked,
    ip: '203.0.113.7',
    joinedAt: 0,
  });
  notifier.online.add('alice').add('bob');
  return { clock, scheduler, live, repo, notifier, logger, service: build(), build, entry };
}
type Setup = ReturnType<typeof setup>;

async function startMatch(
  t: Setup,
  { ready = true, eloA = 1000, eloB = 1000 } = {},
): Promise<string> {
  expect(await t.service.start(t.entry('alice', eloA), t.entry('bob', eloB))).toBe(true);
  const matchId = t.notifier.last('alice', 'match:found')!.matchId;
  if (ready) {
    await t.service.ready('alice', matchId);
    await t.service.ready('bob', matchId);
  }
  return matchId;
}

const hold = (unitId: string): Order => ({ type: 'hold', unitId });
const errorCode = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (e: unknown) => (e instanceof DomainError ? e.code : String(e)),
  );

describe('création et chargement', () => {
  it('apparie deux joueurs : camps, adversaire, carte et réservation de partie', async () => {
    const t = setup();
    const matchId = await startMatch(t, { ready: false, eloA: 1040, eloB: 980 });
    const forAlice = t.notifier.last('alice', 'match:found')!;
    const forBob = t.notifier.last('bob', 'match:found')!;
    expect(forAlice).toMatchObject({ matchId, side: 'A', opponent: { username: 'bob', elo: 980 } });
    expect(forBob).toMatchObject({
      matchId,
      side: 'B',
      opponent: { username: 'alice', elo: 1040 },
    });
    expect(forAlice.map.id).toBe('carrefour');
    expect(forAlice.readyDeadline).toBe(t.clock.time + TIMINGS.readyMs);
    expect(forAlice.serverNow).toBe(t.clock.time);
    expect(await t.live.activeMatch('alice')).toBe(matchId);
    expect(t.repo.matches.get(matchId)!.record.players).toEqual([
      { userId: 'alice', side: 'A', eloBefore: 1040 },
      { userId: 'bob', side: 'B', eloBefore: 980 },
    ]);
  });

  it('refuse une seconde partie à un joueur qui en a déjà une (une partie en cours à la fois)', async () => {
    const t = setup();
    await startMatch(t);
    expect(await t.service.start(t.entry('alice'), t.entry('carol'))).toBe(false);
    expect(await t.service.start(t.entry('carol'), t.entry('bob'))).toBe(false);
    expect(await t.live.activeMatch('carol')).toBeNull();
  });

  it('ne commence le tour 1 que lorsque les deux clients sont prêts', async () => {
    const t = setup();
    const matchId = await startMatch(t, { ready: false });
    await t.service.ready('alice', matchId);
    expect(t.notifier.of('alice', 'turn:start')).toHaveLength(0);
    await t.service.ready('bob', matchId);
    const start = t.notifier.last('bob', 'turn:start')!;
    expect(start).toMatchObject({ matchId, turn: 1, deadline: t.clock.time + TIMINGS.turnMs });
    expect(start.view.side).toBe('B');
    expect(start.view.myUnits.map((u) => u.id)).toEqual(['B-assault', 'B-scout', 'B-sentinel']);
  });

  it('annule la partie si un client ne se charge pas en 10 s, sans toucher à l’ELO', async () => {
    const t = setup();
    const matchId = await startMatch(t, { ready: false });
    await t.service.ready('alice', matchId);
    await t.scheduler.advance(TIMINGS.readyMs);
    expect(t.notifier.last('alice', 'match:end')).toEqual({
      matchId,
      winner: null,
      reason: 'aborted',
      eloDelta: 0,
      score: { A: 0, B: 0 },
      replayId: null,
    });
    expect(t.repo.matches.get(matchId)!.closing).toMatchObject({
      status: 'aborted',
      endReason: null,
    });
    expect(await t.live.load(matchId)).toBeNull();
    expect(await t.live.activeMatch('bob')).toBeNull();
  });
});

describe('planification et résolution', () => {
  it('prévient l’adversaire du verrouillage sans lui montrer les ordres', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    const orders: Order[] = [{ type: 'move', unitId: 'A-assault', path: [[5, 10]] }];
    await t.service.submitOrders('alice', { matchId, turn: 1, orders });
    const locked = t.notifier.of('bob', 'turn:opponent_locked');
    expect(locked).toEqual([{ matchId, turn: 1 }]);
    expect(JSON.stringify(t.notifier.sent.filter((m) => m.userId === 'bob'))).not.toContain(
      'A-assault","path',
    );
    expect(t.notifier.of('alice', 'turn:resolved')).toHaveLength(0);
  });

  it('résout dès que les deux camps ont validé et stocke les ordres tels que passés au moteur', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    const ordersA: Order[] = [{ type: 'move', unitId: 'A-assault', path: [[5, 10]] }];
    const ordersB: Order[] = [hold('B-assault')];
    await t.service.submitOrders('alice', { matchId, turn: 1, orders: ordersA });
    await t.service.submitOrders('bob', { matchId, turn: 1, orders: ordersB });

    const resolved = t.notifier.last('alice', 'turn:resolved')!;
    expect(resolved.turn).toBe(1);
    expect(resolved.events).toContainEqual(
      expect.objectContaining({ type: 'moved', unitId: 'A-assault', to: [5, 10] }),
    );
    expect(t.notifier.last('alice', 'turn:start')!.turn).toBe(2);

    const initial = createInitialState({ map: carrefour, seed: '42' });
    const expected = resolveTurn(initial, { A: ordersA, B: ordersB });
    expect(t.repo.matches.get(matchId)!.turns).toEqual([
      expect.objectContaining({
        turnNumber: 1,
        orders: { A: ordersA, B: ordersB },
        stateHash: stateHash(expected),
      }),
    ]);
  });

  it("à l'échéance, résout avec les ordres reçus : un camp silencieux tient la position", async () => {
    const t = setup();
    const matchId = await startMatch(t);
    await t.service.submitOrders('alice', {
      matchId,
      turn: 1,
      orders: [{ type: 'move', unitId: 'A-assault', path: [[5, 10]] }],
    });
    await t.scheduler.advance(TIMINGS.turnMs - 1);
    expect(t.notifier.of('alice', 'turn:resolved')).toHaveLength(0);
    await t.scheduler.advance(1);
    const resolved = t.notifier.last('bob', 'turn:resolved')!;
    expect(resolved.turn).toBe(1);
    expect(resolved.view.myUnits.find((u) => u.id === 'B-assault')!.pos).toEqual([6, 0]);
    expect(t.repo.matches.get(matchId)!.turns[0]!.orders).toEqual({
      A: [{ type: 'move', unitId: 'A-assault', path: [[5, 10]] }],
      B: [],
    });
  });

  it('une échéance qui tombe en même temps que le second verrouillage ne résout le tour qu’une fois', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    await t.service.submitOrders('alice', { matchId, turn: 1, orders: [hold('A-assault')] });
    const deadline = t.scheduler.tasks.get(`deadline:${matchId}`)!.task;
    const results = await Promise.allSettled([
      deadline(),
      t.service.submitOrders('bob', { matchId, turn: 1, orders: [hold('B-assault')] }),
    ]);
    expect(t.notifier.of('alice', 'turn:resolved').map((r) => r.turn)).toEqual([1]);
    expect(t.repo.matches.get(matchId)!.turns).toHaveLength(1);
    // Selon l'ordre d'arrivée, la soumission de B passe ou arrive après la résolution.
    const second = results[1];
    if (second.status === 'rejected')
      expect((second.reason as DomainError).code).toBe('wrong_turn');
  });

  it('refuse les ordres hors phase, hors tour, en double, hors délai, ou d’un non-joueur', async () => {
    const t = setup();
    const matchId = await startMatch(t, { ready: false });
    const submit = (userId: string, turn = 1) =>
      errorCode(t.service.submitOrders(userId, { matchId, turn, orders: [] }));
    expect(await submit('alice')).toBe('wrong_phase');
    await t.service.ready('alice', matchId);
    await t.service.ready('bob', matchId);
    expect(await submit('mallory')).toBe('not_in_match');
    expect(await submit('alice', 2)).toBe('wrong_turn');
    expect(await submit('alice')).toBe('ok');
    expect(await submit('alice')).toBe('already_submitted');
    t.clock.time += TIMINGS.turnMs + 1; // horloge passée, minuterie pas encore déclenchée
    expect(await submit('bob')).toBe('deadline_passed');
  });

  it('un ordre sur une unité adverse est refusé par le moteur, journalisé et signalé au seul émetteur', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    const stolen: Order = { type: 'move', unitId: 'B-assault', path: [[6, 1]] };
    await t.service.submitOrders('alice', { matchId, turn: 1, orders: [stolen] });
    await t.service.submitOrders('bob', { matchId, turn: 1, orders: [] });
    expect(t.notifier.last('alice', 'turn:resolved')!.rejected).toEqual([
      { order: stolen, reason: 'not_owner' },
    ]);
    expect(t.notifier.last('bob', 'turn:resolved')!.rejected).toEqual([]);
    const bobView = t.notifier.last('bob', 'turn:resolved')!.view;
    expect(bobView.myUnits.find((u) => u.id === 'B-assault')!.pos).toEqual([6, 0]);
    const warnings = t.logger.lines.filter((l) => l.level === 'warn');
    expect(warnings.map((l) => (l.obj as { reason?: string }).reason)).toEqual(['not_owner']);
  });

  it('enchaîne les tours sur les échéances jusqu’à la limite de 30 tours (nul, ELO inchangé)', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    for (let turn = 1; turn <= 30; turn++) await t.scheduler.advance(TIMINGS.turnMs);
    const end = t.notifier.last('alice', 'match:end')!;
    expect(end).toMatchObject({
      matchId,
      winner: null,
      reason: 'draw',
      eloDelta: 0,
      replayId: matchId,
    });
    expect(t.notifier.of('alice', 'turn:resolved')).toHaveLength(30);
    expect(t.repo.matches.get(matchId)!.closing).toMatchObject({
      status: 'finished',
      endReason: 'draw',
      turnsPlayed: 30,
      winnerUserId: null,
    });
    expect(t.scheduler.tasks.size).toBe(0);
  });
});

describe('abandon et fin de partie', () => {
  it("l'abandon donne la victoire à l'adversaire et met l'ELO à jour (K = 32)", async () => {
    const t = setup();
    const matchId = await startMatch(t);
    await t.service.forfeit('bob', matchId);
    expect(t.notifier.last('alice', 'match:end')).toMatchObject({
      winner: 'A',
      reason: 'forfeit',
      eloDelta: 16,
    });
    expect(t.notifier.last('bob', 'match:end')!.eloDelta).toBe(-16);
    expect(t.repo.matches.get(matchId)!.closing!.players).toEqual([
      { userId: 'alice', eloDelta: 16, eloAfter: 1016, score: 0 },
      { userId: 'bob', eloDelta: -16, eloAfter: 984, score: 0 },
    ]);
    expect(await errorCode(t.service.forfeit('bob', matchId))).toBe('not_in_match');
    expect(t.scheduler.tasks.size).toBe(0);
  });

  it('une partie non classée ne change pas l’ELO', async () => {
    const t = setup({ ranked: false });
    const matchId = await startMatch(t);
    await t.service.forfeit('alice', matchId);
    expect(t.notifier.last('alice', 'match:end')!.eloDelta).toBe(0);
    expect(t.notifier.last('bob', 'match:end')).toMatchObject({ winner: 'B', eloDelta: 0 });
  });

  it('une partie déjà close en base ne l’est pas une seconde fois (ni message, ni ELO)', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    await t.repo.close({
      matchId,
      status: 'finished',
      winnerUserId: 'alice',
      endReason: 'forfeit',
      turnsPlayed: 0,
      endedAt: new Date(0),
      players: [],
    });
    await t.service.forfeit('alice', matchId);
    expect(t.notifier.of('alice', 'match:end')).toHaveLength(0);
    expect(await t.live.load(matchId)).toBeNull();
    expect(await t.live.activeMatch('alice')).toBeNull();
    expect(t.logger.lines.some((l) => l.msg.includes('déjà close'))).toBe(true);
  });
});

describe('déconnexion et reprise', () => {
  it('ouvre un délai de grâce de 60 s, puis donne la défaite au joueur absent', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    t.notifier.online.delete('bob');
    await t.service.disconnected('bob');
    expect(t.notifier.last('alice', 'match:opponent_disconnected')).toEqual({
      matchId,
      graceMs: TIMINGS.graceMs,
    });
    await t.scheduler.advance(TIMINGS.graceMs - 1);
    expect(t.notifier.of('alice', 'match:end')).toHaveLength(0);
    await t.scheduler.advance(1);
    expect(t.notifier.last('alice', 'match:end')).toMatchObject({ winner: 'A', reason: 'forfeit' });
    expect(t.repo.closeCalls).toBe(1);
  });

  it('une reconnexion dans le délai annule la défaite et prévient l’adversaire', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    t.notifier.online.delete('bob');
    await t.service.disconnected('bob');
    await t.scheduler.advance(20_000);
    t.notifier.online.add('bob');
    await t.service.connected('bob');
    expect(t.notifier.last('alice', 'match:opponent_reconnected')).toEqual({ matchId });
    await t.scheduler.advance(TIMINGS.graceMs);
    expect(t.notifier.of('alice', 'match:end')).toHaveLength(0);
  });

  it('ignore une déconnexion si une autre connexion du joueur est ouverte', async () => {
    const t = setup();
    await startMatch(t);
    await t.service.disconnected('bob');
    expect(t.notifier.of('alice', 'match:opponent_disconnected')).toHaveLength(0);
  });

  it('match:resume renvoie la vue courante, le tour, l’échéance et l’état des verrouillages', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    await t.service.submitOrders('alice', { matchId, turn: 1, orders: [] });
    const snapshot = await t.service.resume('bob', matchId);
    expect(snapshot).toMatchObject({
      matchId,
      side: 'B',
      phase: 'planning',
      turn: 1,
      deadline: t.clock.time + TIMINGS.turnMs,
      serverNow: t.clock.time,
      opponent: { username: 'alice', elo: 1000 },
      locked: { mine: false, opponent: true },
    });
    expect(snapshot.view.myUnits).toHaveLength(3);
    expect(await errorCode(t.service.resume('mallory', matchId))).toBe('not_in_match');
  });

  it('après un redémarrage, reprend les échéances et laisse 60 s à chacun pour revenir', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    t.scheduler.tasks.clear(); // le process s'arrête : ses minuteries disparaissent
    const restarted = t.build();
    expect(await restarted.recover()).toBe(1);
    t.notifier.online.clear();
    await restarted.connected('alice');
    await t.scheduler.advance(TIMINGS.graceMs);
    expect(t.notifier.last('alice', 'match:end')).toMatchObject({
      matchId,
      winner: 'A',
      reason: 'forfeit',
    });
    // Entre-temps, les tours ont continué à leurs échéances.
    expect(t.notifier.of('alice', 'turn:resolved').length).toBeGreaterThanOrEqual(1);
  });

  it('si personne ne revient après un redémarrage, la partie est annulée, sans perdant désigné', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    await t.service.submitOrders('alice', { matchId, turn: 1, orders: [] });
    await t.service.submitOrders('bob', { matchId, turn: 1, orders: [] });
    t.scheduler.tasks.clear();
    const restarted = t.build();
    await restarted.recover();
    t.notifier.online.clear();
    await t.scheduler.advance(TIMINGS.graceMs);
    for (const user of ['alice', 'bob']) {
      expect(t.notifier.of(user, 'match:end')).toEqual([
        expect.objectContaining({ matchId, winner: null, reason: 'aborted', eloDelta: 0 }),
      ]);
    }
    expect(t.repo.closeCalls).toBe(1);
    const closing = t.repo.matches.get(matchId)!.closing!;
    expect(closing).toMatchObject({ status: 'aborted', winnerUserId: null });
    expect(closing.turnsPlayed).toBeGreaterThanOrEqual(1);
    expect(closing.players.map((p) => p.eloDelta)).toEqual([0, 0]);
    expect(await restarted.activeMatchOf('alice')).toBeNull();
  });

  it('si les deux joueurs partent, celui parti le premier perd à la fin de son délai', async () => {
    const t = setup();
    const matchId = await startMatch(t);
    t.notifier.online.delete('alice');
    await t.service.disconnected('alice');
    await t.scheduler.advance(5_000);
    t.notifier.online.delete('bob');
    await t.service.disconnected('bob');
    await t.scheduler.advance(TIMINGS.graceMs - 5_000);
    expect(t.notifier.last('bob', 'match:end')).toMatchObject({
      matchId,
      winner: 'B',
      reason: 'forfeit',
    });
  });
});
