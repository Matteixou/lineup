import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  RULES,
  UNIT_STATS,
  canonicalJson,
  cellKey,
  createInitialState,
  eventsFor,
  inBounds,
  indexMap,
  isWall,
  resolveTurn,
  resolveTurnWithEvents,
  planningState,
  smokeKeys,
  stateHash,
  validateOrder,
  viewFor,
  visibleKeys,
  type EndReason,
  type GameMap,
  type GameState,
  type Side,
  type TurnOrders,
  type TurnOutcome,
} from '../src';
import { TestRng, botTurn, type BotProfile, type BotTurn } from './bot';
import { carrefour, deepFreeze, openMap } from './helpers';
import { mirrorMismatch } from './mirror';

/**
 * 10 000 parties par défaut (critère du jalon J1), réparties en plusieurs fichiers de test pour que
 * Vitest les joue en parallèle. `ENGINE_PROPERTY_RUNS` change le total (voir vitest.config.ts).
 */
const RUNS = Number(process.env.ENGINE_PROPERTY_RUNS ?? 10_000);

interface Stats {
  games: number;
  turns: number;
  endReasons: Record<EndReason, number>;
  accepted: Record<string, number>;
  rejected: number;
  events: Record<string, number>;
  hits: number;
  hiddenEnemyChecks: number;
  previewChecks: number;
}

const newStats = (): Stats => ({
  games: 0,
  turns: 0,
  endReasons: { elimination: 0, objectives: 0, turn_limit: 0, forfeit: 0, draw: 0 },
  accepted: {},
  rejected: 0,
  events: {},
  hits: 0,
  hiddenEnemyChecks: 0,
  previewChecks: 0,
});

const bump = (record: Record<string, number>, key: string) => {
  record[key] = (record[key] ?? 0) + 1;
};

/** Assertion légère : `expect` coûte trop cher appelé des millions de fois. */
function check(condition: boolean, message: string, detail?: unknown): asserts condition {
  if (!condition)
    throw new Error(`${message}${detail === undefined ? '' : ` : ${JSON.stringify(detail)}`}`);
}

const sameOrders = (a: unknown[], b: unknown[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/** Vérifie tous les invariants du cahier des charges sur un tour résolu. */
function checkTurn(
  prev: GameState,
  outcome: TurnOutcome,
  bots: Record<Side, BotTurn>,
  stats: Stats,
): void {
  const next = outcome.state;
  const idx = indexMap(next.map);
  const width = next.map.width;

  // Aperçu client : sur la vue du joueur, validateOrder rend le même verdict que sur l'état
  // complet, pour tout ordre (légal ou non) donné à l'une de ses unités.
  for (const side of ['A', 'B'] as const) {
    const preview = planningState(prev.map, viewFor(prev, side));
    for (const order of bots[side].orders) {
      const unitId = (order as { unitId?: unknown } | null)?.unitId;
      if (!prev.units.some((u) => u.id === unitId && u.side === side)) continue;
      stats.previewChecks++;
      const expected = canonicalJson(validateOrder(prev, side, order));
      const actual = canonicalJson(validateOrder(preview, side, order));
      check(actual === expected, 'aperçu client différent de la validation serveur', {
        side,
        order,
        expected,
        actual,
      });
    }
  }

  // Les ordres légaux du bot sont acceptés, les illégaux rejetés (le test n'est pas vacant).
  for (const side of ['A', 'B'] as const) {
    const illegal = bots[side].orders.filter((_, i) => !bots[side].legal[i]);
    const rejected = outcome.rejected.filter((r) => r.side === side).map((r) => r.order);
    check(sameOrders(rejected, illegal), 'ordres légaux refusés ou illégaux acceptés', {
      rejected,
      illegal,
    });
    bots[side].orders.forEach((o, i) => {
      if (bots[side].legal[i]) bump(stats.accepted, (o as { type: string }).type);
    });
  }
  stats.rejected += outcome.rejected.length;

  check(next.turn === prev.turn + 1, 'le tour n’avance pas de 1');
  check(prev.turn <= RULES.maxTurns, 'partie au-delà de la limite de tours');

  // Deux unités n'occupent jamais la même case ; aucune n'est dans un mur ou hors de la carte.
  const occupied = new Set<number>();
  for (const unit of next.units) {
    check(inBounds(next.map, unit.pos), 'unité hors de la carte', unit);
    check(!isWall(idx, unit.pos), 'unité dans un mur', unit);
    const k = cellKey(width, unit.pos);
    check(!occupied.has(k), 'deux unités sur la même case', unit);
    occupied.add(k);
    // Les PV restent entre 0 et le maximum de la classe (une unité à 0 PV est retirée).
    check(unit.hp > 0, 'unité à 0 PV encore en jeu', unit);
    check(unit.hp <= UNIT_STATS[unit.cls].maxHp, 'PV au-dessus du maximum', unit);
    check(
      prev.units.some((u) => u.id === unit.id),
      'unité apparue',
      unit,
    );
  }

  for (const event of outcome.events) {
    bump(stats.events, event.type === 'blocked' ? `blocked:${event.action}` : event.type);
    if (event.type === 'ability') bump(stats.events, `ability:${event.ability}`);
    if (event.type === 'shot' && event.hit) stats.hits++;
    if (event.type === 'damaged') {
      const max = UNIT_STATS[prev.units.find((u) => u.id === event.unitId)!.cls].maxHp;
      check(event.hp >= 0 && event.hp < max, 'PV hors bornes après dégâts', event);
    }
    if (event.type === 'killed')
      check(!next.units.some((u) => u.id === event.unitId), 'unité morte restée en jeu', event);
  }

  // Le score ne baisse jamais et ne gagne qu'un point par zone contrôlée.
  for (const side of ['A', 'B'] as const) {
    const captures = outcome.events.filter((e) => e.type === 'captured' && e.side === side).length;
    check(next.score[side] - prev.score[side] === captures, 'score incohérent avec les captures');
  }

  // Brouillard : viewFor(state, A) ne contient aucune unité de B hors de la vision de A,
  // et aucun événement filtré ne mentionne un ennemi vivant caché.
  const smoke = smokeKeys(next);
  for (const side of ['A', 'B'] as const) {
    const visible = visibleKeys(next, side);
    const view = viewFor(next, side);
    const enemies = next.units.filter((u) => u.side !== side);
    const expected = enemies.filter((u) => visible.has(cellKey(width, u.pos))).map((u) => u.id);
    check(
      view.visibleEnemies.map((u) => u.id).join() === expected.join(),
      'visibleEnemies ne correspond pas à la vision',
      { side, visibleEnemies: view.visibleEnemies, expected },
    );
    check(!view.visibleCells.some((c) => smoke.has(cellKey(width, c))), 'case enfumée visible');
    check(
      view.effects.every((e) => e.kind === 'smoke' || e.side === side),
      'révélation adverse visible',
    );
    const payload = JSON.stringify({ view, events: eventsFor(outcome.events, next, side) });
    for (const enemy of enemies) {
      if (visible.has(cellKey(width, enemy.pos))) continue;
      stats.hiddenEnemyChecks++;
      check(!payload.includes(`"${enemy.id}"`), `fuite de l’ennemi caché ${enemy.id}`, {
        side,
        payload,
      });
    }
  }
}

interface PlayedGame {
  map: GameMap;
  seed: bigint;
  turns: { orders: TurnOrders; hash: string }[];
  final: GameState;
}

function playGame(
  map: GameMap,
  seed: number,
  profiles: Record<Side, BotProfile>,
  stats: Stats,
): PlayedGame {
  const rng = new TestRng(seed);
  const gameSeed = BigInt(seed) * 2_654_435_761n;
  let state = deepFreeze(createInitialState({ map, seed: gameSeed }));
  const turns: PlayedGame['turns'] = [];
  while (state.result.status === 'in_progress') {
    const bots = {
      A: botTurn(state, 'A', rng, profiles.A),
      B: botTurn(state, 'B', rng, profiles.B),
    };
    const orders = { A: bots.A.orders, B: bots.B.orders } as TurnOrders;
    const outcome = resolveTurnWithEvents(state, orders);
    checkTurn(state, outcome, bots, stats);
    // Équité : la position tournée de 180°, camps échangés, donne le résultat tourné.
    const mismatch = mirrorMismatch(state, orders, outcome);
    check(mismatch === null, `asymétrie entre les camps au tour ${state.turn}`, mismatch);
    turns.push({ orders, hash: stateHash(outcome.state) });
    state = deepFreeze(outcome.state);
  }
  stats.games++;
  stats.turns += turns.length;
  stats.endReasons[state.result.reason]++;
  return { map, seed: gameSeed, turns, final: state };
}

const probability = (max = 1) => fc.double({ min: 0, max, noNaN: true });
const profileArb: fc.Arbitrary<BotProfile> = fc.record({
  illegalRate: probability(0.3),
  aggression: probability(),
  zoneFocus: probability(),
  abilityRate: probability(0.4),
  passivity: probability(0.7),
});

/** Joue la part `shard` (1 à `shards`) des RUNS parties. */
export function describePropertyShard(shard: number, shards: number): void {
  const runs = Math.floor(RUNS / shards) + (shard <= RUNS % shards ? 1 : 0);
  describe(`propriétés du moteur : ${runs} parties aléatoires (lot ${shard}/${shards}, ${RUNS} au total)`, () => {
    it(
      'aucune violation d’invariant, et un replay retombe sur le même state_hash à chaque tour',
      () => {
        const stats = newStats();
        fc.assert(
          fc.property(
            fc.integer({ min: 1, max: 0x7fffffff }),
            profileArb,
            profileArb,
            fc.integer({ min: 0, max: 4 }),
            (seed, profileA, profileB, mapPick) => {
              const map = mapPick === 0 ? openMap() : carrefour;
              const game = playGame(map, seed, { A: profileA, B: profileB }, stats);

              // Déterminisme : état initial + ordres de chaque tour suffisent à reconstruire la partie.
              let replay = createInitialState({ map: game.map, seed: game.seed });
              game.turns.forEach((turn, i) => {
                replay = resolveTurn(replay, turn.orders);
                check(stateHash(replay) === turn.hash, `replay divergent au tour ${i + 1}`);
              });
              check(
                canonicalJson(replay) === canonicalJson(game.final),
                'état final du replay différent',
              );
            },
          ),
          { numRuns: runs },
        );

        console.log(
          `[moteur, lot ${shard}/${shards}] ${stats.games} parties, ${stats.turns} tours (moyenne ${(stats.turns / stats.games).toFixed(1)})\n` +
            `  fins : ${JSON.stringify(stats.endReasons)}\n` +
            `  ordres acceptés : ${JSON.stringify(stats.accepted)}, rejetés : ${stats.rejected}\n` +
            `  événements : ${JSON.stringify(stats.events)}, tirs au but : ${stats.hits}\n` +
            `  contrôles d'ennemis cachés : ${stats.hiddenEnemyChecks}\n` +
            `  aperçus client comparés au serveur : ${stats.previewChecks}`,
        );

        // Garde-fous contre un test vacant : toutes les fins et toutes les mécaniques sont exercées.
        expect(stats.games).toBe(runs);
        if (runs >= 1000) {
          expect(stats.endReasons.elimination).toBeGreaterThan(0);
          expect(stats.endReasons.objectives).toBeGreaterThan(0);
          expect(stats.endReasons.turn_limit).toBeGreaterThan(0);
          expect(stats.endReasons.draw).toBeGreaterThan(0);
          for (const type of ['move', 'shoot', 'ability', 'hold'])
            expect(stats.accepted[type]).toBeGreaterThan(0);
          for (const type of [
            'moved',
            'blocked:move',
            'blocked:shoot',
            'shot',
            'damaged',
            'killed',
            'captured',
            'ability:sprint',
            'ability:reveal',
            'ability:smoke',
          ]) {
            expect(stats.events[type], type).toBeGreaterThan(0);
          }
          expect(stats.hits).toBeGreaterThan(0);
          expect(stats.rejected).toBeGreaterThan(0);
          expect(stats.hiddenEnemyChecks).toBeGreaterThan(0);
          expect(stats.previewChecks).toBeGreaterThan(0);
        }
      },
      15 * 60_000,
    );
  });
}
