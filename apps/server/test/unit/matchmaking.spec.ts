import { describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '../../src/adapters/system/system';
import { DomainError } from '../../src/domain/errors';
import { Matchmaker, eloRange, findPairs, queueStatus } from '../../src/domain/matchmaking';
import type { QueueEntry } from '../../src/domain/ports';
import {
  FakeClock,
  MemoryLiveMatchStore,
  MemoryQueueStore,
  MemoryUserRepository,
  RecordingLogger,
  RecordingNotifier,
  userRecord,
} from './fakes';

const entry = (
  userId: string,
  elo: number,
  joinedAt = 0,
  extra: Partial<QueueEntry> = {},
): QueueEntry => ({
  userId,
  username: userId,
  elo,
  ranked: true,
  ip: `ip-${userId}`,
  joinedAt,
  ...extra,
});
const ids = (pairs: [QueueEntry, QueueEntry][]) => pairs.map(([a, b]) => [a.userId, b.userId]);
const strict = { allowSameIpRanked: false };

describe('fourchette d’ELO', () => {
  it('part de ± 100 et s’élargit de 50 toutes les 10 s d’attente', () => {
    expect(eloRange(0)).toBe(100);
    expect(eloRange(9_999)).toBe(100);
    expect(eloRange(10_000)).toBe(150);
    expect(eloRange(25_000)).toBe(200);
    expect(eloRange(-5)).toBe(100);
  });
});

describe('appariement', () => {
  it("apparie l'adversaire d'ELO le plus proche, le plus ancien en premier (camp A)", () => {
    const pairs = findPairs(
      [entry('b', 1080, 5), entry('a', 1000, 1), entry('c', 1010, 9)],
      10,
      strict,
    );
    expect(ids(pairs)).toEqual([['a', 'c']]);
  });

  it('respecte la fourchette, puis apparie quand elle s’élargit avec l’attente', () => {
    const queue = [entry('a', 1000, 0), entry('b', 1140, 0)];
    expect(findPairs(queue, 9_999, strict)).toEqual([]);
    expect(ids(findPairs(queue, 10_000, strict))).toEqual([['a', 'b']]);
  });

  it('suffit que la fourchette du plus patient couvre l’écart', () => {
    const queue = [entry('old', 1000, 0), entry('new', 1240, 39_000)];
    expect(ids(findPairs(queue, 40_000, strict))).toEqual([['old', 'new']]);
  });

  it('ne mélange pas file classée et file non classée', () => {
    const queue = [entry('a', 1000), entry('b', 1000, 0, { ranked: false })];
    expect(findPairs(queue, 0, strict)).toEqual([]);
  });

  it('interdit une partie classée entre deux comptes de même IP, sauf configuration contraire', () => {
    const queue = [entry('a', 1000, 0, { ip: '1.2.3.4' }), entry('b', 1000, 0, { ip: '1.2.3.4' })];
    expect(findPairs(queue, 0, strict)).toEqual([]);
    expect(ids(findPairs(queue, 0, { allowSameIpRanked: true }))).toEqual([['a', 'b']]);
    const casual = queue.map((e) => ({ ...e, ranked: false }));
    expect(ids(findPairs(casual, 0, strict))).toEqual([['a', 'b']]);
  });

  it('forme plusieurs paires sans réutiliser un joueur, de façon déterministe', () => {
    const queue = [
      entry('d', 1300, 3),
      entry('a', 1000, 0),
      entry('c', 1290, 2),
      entry('b', 1020, 1),
    ];
    expect(ids(findPairs(queue, 5, strict))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(findPairs([...queue].reverse(), 5, strict)).toEqual(findPairs(queue, 5, strict));
  });

  it('donne la position dans sa propre file, par ordre d’arrivée', () => {
    const queue = [entry('a', 1000, 0), entry('x', 1000, 1, { ranked: false }), entry('b', 900, 2)];
    expect(queueStatus(queue[2]!, queue, 12_002)).toEqual({
      position: 2,
      waitedMs: 12_000,
      eloRange: 150,
    });
  });
});

function setup(startMatch = vi.fn(() => Promise.resolve(true))) {
  const clock = new FakeClock(0);
  const queue = new MemoryQueueStore();
  const live = new MemoryLiveMatchStore();
  const users = new MemoryUserRepository();
  const notifier = new RecordingNotifier();
  for (const [id, elo] of [
    ['a', 1000],
    ['b', 1050],
    ['c', 1500],
  ] as const) {
    users.add(userRecord({ id, username: id, elo }));
  }
  const matchmaker = new Matchmaker({
    queue,
    live,
    users,
    clock,
    locks: new KeyedMutex(),
    notifier,
    logger: new RecordingLogger(),
    startMatch,
    options: { allowSameIpRanked: false, statusEveryMs: 5_000 },
  });
  return { clock, queue, live, users, notifier, matchmaker, startMatch };
}

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (e: unknown) => (e instanceof DomainError ? e.code : String(e)),
  );

describe('file d’attente', () => {
  it('rejoindre renvoie la position et la fourchette ; une seule entrée par joueur', async () => {
    const t = setup();
    expect(await t.matchmaker.join('a', true, '1.1.1.1')).toEqual({
      position: 1,
      waitedMs: 0,
      eloRange: 100,
    });
    expect(await code(t.matchmaker.join('a', true, '1.1.1.1'))).toBe('already_in_queue');
    expect((await t.queue.get('a'))!.elo).toBe(1000);
  });

  it('refuse un joueur qui a déjà une partie, ou un compte banni', async () => {
    const t = setup();
    await t.live.claimActiveMatch('a', 'm1');
    expect(await code(t.matchmaker.join('a', true, '1.1.1.1'))).toBe('already_in_match');
    t.users.users.get('b')!.bannedAt = new Date();
    expect(await code(t.matchmaker.join('b', true, '1.1.1.1'))).toBe('unauthorized');
  });

  it('quitter la file avant l’appariement (F07)', async () => {
    const t = setup();
    expect(await code(t.matchmaker.leave('a'))).toBe('not_in_queue');
    await t.matchmaker.join('a', true, '1.1.1.1');
    await t.matchmaker.leave('a');
    expect(await t.queue.entries()).toEqual([]);
  });

  it('au démarrage, vide la file héritée : ses joueurs ne sont plus connectés', async () => {
    const t = setup();
    await t.matchmaker.join('a', true, '1.1.1.1');
    await t.matchmaker.join('c', false, '2.2.2.2');
    expect(await t.matchmaker.reset()).toBe(2);
    expect(await t.queue.entries()).toEqual([]);
    expect(await t.matchmaker.join('a', true, '1.1.1.1')).toMatchObject({ position: 1 });
  });

  it('un passage apparie deux joueurs proches et les retire de la file', async () => {
    const t = setup();
    await t.matchmaker.join('a', true, '1.1.1.1');
    await t.matchmaker.join('c', true, '3.3.3.3');
    await t.matchmaker.join('b', true, '2.2.2.2');
    await t.matchmaker.tick();
    expect(t.startMatch).toHaveBeenCalledTimes(1);
    expect(t.startMatch.mock.calls[0]!.map((e) => (e as QueueEntry).userId)).toEqual(['a', 'b']);
    expect((await t.queue.entries()).map((e) => e.userId)).toEqual(['c']);
  });

  it('remet les joueurs dans la file si la partie ne peut pas être créée', async () => {
    const t = setup(vi.fn(() => Promise.reject(new Error('base indisponible'))));
    await t.matchmaker.join('a', true, '1.1.1.1');
    await t.matchmaker.join('b', true, '2.2.2.2');
    await t.matchmaker.tick();
    expect((await t.queue.entries()).map((e) => e.userId).sort()).toEqual(['a', 'b']);
  });

  it('envoie queue:status toutes les 5 s pendant l’attente', async () => {
    const t = setup();
    await t.matchmaker.join('c', true, '3.3.3.3');
    t.clock.time = 4_000;
    await t.matchmaker.tick();
    expect(t.notifier.of('c', 'queue:status')).toHaveLength(0);
    t.clock.time = 5_000;
    await t.matchmaker.tick();
    t.clock.time = 10_000;
    await t.matchmaker.tick();
    expect(t.notifier.of('c', 'queue:status')).toEqual([
      { position: 1, waitedMs: 5_000, eloRange: 100 },
      { position: 1, waitedMs: 10_000, eloRange: 150 },
    ]);
  });

  it("n'empile pas les passages : un passage lent n'en déclenche pas un second", async () => {
    let release = (): void => undefined;
    const slow = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          release = () => {
            resolve(true);
          };
        }),
    );
    const t = setup(slow);
    await t.matchmaker.join('a', true, '1.1.1.1');
    await t.matchmaker.join('b', true, '2.2.2.2');
    const first = t.matchmaker.tick();
    await t.matchmaker.tick();
    await vi.waitFor(() => {
      expect(slow).toHaveBeenCalledTimes(1);
    });
    release();
    await first;
    expect(slow).toHaveBeenCalledTimes(1);
  });
});
