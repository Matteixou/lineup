/**
 * Jalon J2 : deux clients scripts jouent une partie classée complète contre le vrai serveur.
 * Puis on vérifie, depuis PostgreSQL seul, que le replay retombe sur le même state_hash à chaque
 * tour, et que chaque paquet reçu est exactement la projection filtrée de l'état réel.
 */
import {
  createInitialState,
  eventsFor,
  resolveTurnWithEvents,
  stateHash,
  viewFor,
  visibleKeys,
  cellKey,
  type GameState,
  type Side,
  type TurnOutcome,
} from '@lineup/engine';
import type { MatchEnd, TurnResolved, TurnStart } from '@lineup/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planOrders } from '../../scripts/bot';
import type { ScriptClient } from '../../scripts/script-client';
import { PrismaMatchRepository } from '../../src/adapters/prisma/repositories';
import type { ReplayRecord } from '../../src/domain/ports';
import { startHarness, type Harness } from './harness';

describe('partie complète entre deux clients scripts', () => {
  let h: Harness;
  let a: ScriptClient;
  let b: ScriptClient;
  let ends: Record<Side, MatchEnd>;
  let replay: ReplayRecord;
  /** États au début de chaque tour (index = numéro du tour) et résolutions, rejoués depuis la base. */
  const startStates: GameState[] = [];
  const outcomes: TurnOutcome[] = [];

  beforeAll(async () => {
    h = await startHarness();
    const first = await h.player('alice');
    const second = await h.player('bob');
    await first.emit('queue:join', { ranked: true });
    await second.emit('queue:join', { ranked: true });
    const [endFirst, endSecond] = await Promise.all([
      first.playMatch(planOrders),
      second.playMatch(planOrders),
    ]);
    const foundFirst = first.received('match:found')[0]!;
    [a, b] = foundFirst.side === 'A' ? [first, second] : [second, first];
    ends = foundFirst.side === 'A' ? { A: endFirst, B: endSecond } : { A: endSecond, B: endFirst };

    replay = (await new PrismaMatchRepository(h.server.prisma).replay(foundFirst.matchId))!;
    let state = createInitialState({ map: h.server.config.map, seed: replay.seed });
    for (const turn of replay.turns) {
      startStates[turn.turnNumber] = state;
      const outcome = resolveTurnWithEvents(state, turn.orders);
      outcomes[turn.turnNumber] = outcome;
      state = outcome.state;
    }
  }, 120_000);

  afterAll(() => h.close());

  it('se termine pour les deux joueurs avec le même résultat', () => {
    expect(ends.A.matchId).toBe(ends.B.matchId);
    expect(ends.A.winner).toBe(ends.B.winner);
    expect(ends.A.reason).toBe(ends.B.reason);
    expect(['elimination', 'objectives', 'turn_limit', 'draw']).toContain(ends.A.reason);
    expect(replay.turns.length).toBeGreaterThanOrEqual(1);
    expect(replay.status).toBe('finished');
    expect(replay.turnsPlayed).toBe(replay.turns.length);
  });

  it('un replay rejoué depuis PostgreSQL retombe sur le même state_hash à chaque tour', () => {
    for (const turn of replay.turns) {
      expect(stateHash(outcomes[turn.turnNumber]!.state), `tour ${turn.turnNumber}`).toBe(
        turn.stateHash,
      );
    }
    const final = outcomes.at(-1)!.state;
    expect(final.result.status).toBe('finished');
    const winnerSide =
      final.result.status === 'finished' && 'winner' in final.result ? final.result.winner : null;
    expect(ends.A.winner).toBe(winnerSide);
    expect(replay.players.map((p) => p.score)).toEqual([final.score.A, final.score.B]);
  });

  it("met l'ELO à jour une fois, en somme nulle, et l'inscrit dans l'historique", async () => {
    expect(ends.A.eloDelta + ends.B.eloDelta).toBe(0);
    if (ends.A.winner === 'A') expect(ends.A.eloDelta).toBe(16);
    if (ends.A.winner === null) expect(ends.A.eloDelta).toBe(0);
    for (const [client, side] of [
      [a, 'A'],
      [b, 'B'],
    ] as const) {
      const me = await client.request<{ elo: number; stats: { played: number } }>('GET', '/me', {
        auth: true,
      });
      expect(me.body.elo).toBe(1000 + ends[side].eloDelta);
      expect(me.body.stats.played).toBe(1);
      const player = replay.players.find((p) => p.side === side)!;
      expect(player).toMatchObject({ eloBefore: 1000, eloAfter: 1000 + ends[side].eloDelta });
    }
  });

  it('chaque vue et chaque liste d’événements reçues sont exactement la projection filtrée de l’état réel', () => {
    for (const [client, side] of [
      [a, 'A'],
      [b, 'B'],
    ] as const) {
      const starts = client.received('turn:start');
      const resolved = client.received('turn:resolved');
      expect(resolved.map((r) => r.turn)).toEqual(replay.turns.map((t) => t.turnNumber));
      for (const start of starts) {
        expect(start.view, `turn:start ${start.turn} (${side})`).toEqual(
          viewFor(startStates[start.turn]!, side),
        );
      }
      for (const r of resolved) {
        const outcome = outcomes[r.turn]!;
        expect(r.view, `turn:resolved ${r.turn} (${side})`).toEqual(viewFor(outcome.state, side));
        expect(r.events).toEqual(eventsFor(outcome.events, outcome.state, side));
        expect(r.score).toEqual(outcome.state.score);
      }
    }
  });

  it('expose sur /metrics la résolution et la diffusion de chaque tour, et la partie terminée', async () => {
    const response = await fetch(`${h.url}/metrics`);
    expect(response.status).toBe(200);
    const text = await response.text();
    const count = (name: string): number =>
      Number(new RegExp(`^${name} (\\d+)`, 'm').exec(text)?.[1] ?? Number.NaN);
    expect(count('lineup_turn_resolution_seconds_count')).toBe(replay.turns.length);
    expect(count('lineup_turn_broadcast_seconds_count')).toBe(replay.turns.length);
    expect(text).toMatch(/^lineup_matches_ended_total\{outcome="finished"\} 1$/m);
    expect(text).toMatch(/^lineup_matches_active 0$/m);
  });

  it('aucun paquet ne contient une unité ennemie vivante hors de la vision du joueur (anti-wallhack)', () => {
    let checks = 0;
    for (const [client, side] of [
      [a, 'A'],
      [b, 'B'],
    ] as const) {
      for (const packet of client.packets) {
        const json = JSON.stringify(packet.payload);
        // Jamais l'état complet : ni graine, ni PRNG, ni liste brute des unités.
        expect(json).not.toMatch(/"(rng|seed|units)"/);
        let state: GameState | undefined;
        if (packet.event === 'turn:start') state = startStates[(packet.payload as TurnStart).turn];
        if (packet.event === 'turn:resolved')
          state = outcomes[(packet.payload as TurnResolved).turn]?.state;
        if (!state) continue;
        const seen = visibleKeys(state, side);
        for (const enemy of state.units.filter((u) => u.side !== side)) {
          if (seen.has(cellKey(state.map.width, enemy.pos))) continue;
          checks++;
          expect(json, `${packet.event} : ${enemy.id} caché`).not.toContain(`"${enemy.id}"`);
        }
      }
    }
    expect(checks).toBeGreaterThan(0);
  });
});
