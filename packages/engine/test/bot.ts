import {
  UNIT_STATS,
  cellKey,
  findPath,
  keyToCell,
  manhattan,
  nextRandom,
  reachableCells,
  validateOrder,
  viewFor,
  type Cell,
  type GameState,
  type PlayerView,
  type Side,
  type Unit,
} from '../src';

/** Générateur aléatoire des tests, indépendant de l'état de la partie. */
export class TestRng {
  constructor(private state: number) {}
  next(): number {
    const r = nextRandom(this.state);
    this.state = r.state;
    return r.value;
  }
  int(max: number): number {
    return Math.floor(this.next() * max);
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(items.length)]!;
  }
}

export interface BotProfile {
  /** Part des ordres volontairement invalides ou malformés. */
  illegalRate: number;
  /** Probabilité de tirer sur un ennemi visible à portée. */
  aggression: number;
  /** Probabilité de viser une zone d'objectif plutôt qu'un ennemi. */
  zoneFocus: number;
  abilityRate: number;
  /** Probabilité de tenir la position au lieu de bouger. */
  passivity: number;
}

export interface BotTurn {
  orders: unknown[];
  /** Pour chaque ordre, s'il est censé être accepté par le moteur. */
  legal: boolean[];
}

/**
 * Bot de test : joue uniquement à partir de sa vue (comme un vrai client), mélange des ordres
 * légaux variés (déplacements vers les zones ou les ennemis, tirs, tirs prédictifs, capacités)
 * et des ordres illégaux ou malformés, pour exercer toutes les branches du moteur.
 */
export function botTurn(state: GameState, side: Side, rng: TestRng, profile: BotProfile): BotTurn {
  const view = viewFor(state, side);
  const turn: BotTurn = { orders: [], legal: [] };
  const push = (order: unknown, legal: boolean) => {
    turn.orders.push(order);
    turn.legal.push(legal);
  };

  for (const unit of view.myUnits) {
    if (rng.next() < profile.illegalRate) {
      const bad = illegalOrder(state, side, unit, rng);
      push(bad.order, false);
      if (!bad.consumesUnit) push(...legalOrder(state, side, view, unit, rng, profile));
      continue;
    }
    push(...legalOrder(state, side, view, unit, rng, profile));
  }

  // De temps en temps, un second ordre pour une unité déjà commandée : doublon refusé.
  const first = view.myUnits[0];
  if (first && rng.next() < profile.illegalRate / 2)
    push({ type: 'hold', unitId: first.id }, false);
  return turn;
}

function legalOrder(
  state: GameState,
  side: Side,
  view: PlayerView,
  unit: Unit,
  rng: TestRng,
  profile: BotProfile,
): [unknown, boolean] {
  const stats = UNIT_STATS[unit.cls];
  const ok = (order: unknown): boolean => validateOrder(state, side, order).ok;

  const targets = view.visibleEnemies
    .map((e) => ({ type: 'shoot', unitId: unit.id, target: e.pos }))
    .filter(ok);
  if (targets.length > 0 && rng.next() < profile.aggression) return [rng.pick(targets), true];

  if (state.turn >= unit.abilityReadyTurn && rng.next() < profile.abilityRate) {
    const order = { type: 'ability', unitId: unit.id, target: abilityTarget(view, unit, rng) };
    if (ok(order)) return [order, true];
  }

  if (rng.next() < 0.1) {
    // Tir prédictif à l'aveugle sur une case quelconque à portée.
    const target: Cell = [
      unit.pos[0] + rng.int(2 * stats.range + 1) - stats.range,
      unit.pos[1] + rng.int(5) - 2,
    ];
    const order = { type: 'shoot', unitId: unit.id, target };
    if (ok(order)) return [order, true];
  }

  if (rng.next() < profile.passivity) return [{ type: 'hold', unitId: unit.id }, true];

  const goal = chooseGoal(view, unit, rng, profile);
  const reach = reachableCells(state.map, unit.pos, stats.move);
  let best: Cell | undefined;
  let bestScore = Infinity;
  // Le bot évite en général les cases où il voit déjà une unité (les collisions restent possibles).
  const taken = new Set(
    [...view.myUnits, ...view.visibleEnemies].map((u) => cellKey(state.map.width, u.pos)),
  );
  const avoidTaken = rng.next() < 0.9;
  for (const k of reach.keys()) {
    if (avoidTaken && taken.has(k)) continue;
    const cell = keyToCell(state.map.width, k);
    const score = manhattan(cell, goal) + rng.next() * 1.5;
    if (score < bestScore) {
      bestScore = score;
      best = cell;
    }
  }
  const path = best && findPath(state.map, unit.pos, best, stats.move);
  if (path && path.length > 0) return [{ type: 'move', unitId: unit.id, path }, true];
  return [{ type: 'hold', unitId: unit.id }, true];
}

function chooseGoal(view: PlayerView, unit: Unit, rng: TestRng, profile: BotProfile): Cell {
  const zones = view.objectives.filter((z) => z.controlledBy !== view.side);
  if (zones.length > 0 && rng.next() < profile.zoneFocus) return rng.pick(rng.pick(zones).cells);
  if (view.visibleEnemies.length > 0) return rng.pick(view.visibleEnemies).pos;
  return view.objectives.length > 0 ? rng.pick(rng.pick(view.objectives).cells) : unit.pos;
}

function abilityTarget(view: PlayerView, unit: Unit, rng: TestRng): Cell {
  const enemy = view.visibleEnemies[0];
  switch (UNIT_STATS[unit.cls].ability) {
    case 'sprint':
      return view.objectives.length > 0 ? rng.pick(rng.pick(view.objectives).cells) : unit.pos;
    case 'reveal':
      // Vers le camp adverse : A démarre en bas, B en haut.
      return [
        unit.pos[0] + rng.int(5) - 2,
        unit.pos[1] + (view.side === 'A' ? -1 : 1) * (3 + rng.int(3)),
      ];
    case 'smoke':
      return enemy
        ? [Math.min(enemy.pos[0], 10), Math.min(enemy.pos[1], 10)]
        : [unit.pos[0] + rng.int(5) - 2, unit.pos[1] + rng.int(5) - 2];
  }
}

/** Un ordre volontairement refusé. `consumesUnit` : il occupe le créneau de l'unité. */
function illegalOrder(
  state: GameState,
  side: Side,
  unit: Unit,
  rng: TestRng,
): { order: unknown; consumesUnit: boolean } {
  const stats = UNIT_STATS[unit.cls];
  const [x, y] = unit.pos;
  const enemy = state.units.find((u) => u.side !== side);
  const own = (order: unknown) => ({ order, consumesUnit: true });
  switch (rng.int(12)) {
    case 0:
      return { order: null, consumesUnit: false };
    case 1:
      return { order: { type: 'nuke', unitId: unit.id }, consumesUnit: true };
    case 2:
      return own({ type: 'move', unitId: unit.id, path: 'north' });
    case 3:
      return own({
        type: 'move',
        unitId: unit.id,
        path: Array.from({ length: stats.move + 1 + rng.int(3) }, (_, i) => [x, y + i + 1]),
      });
    case 4:
      return own({ type: 'move', unitId: unit.id, path: [[x + 2, y]] });
    case 5:
      return own({ type: 'shoot', unitId: unit.id, target: [x, y] });
    case 6:
      return own({ type: 'shoot', unitId: unit.id, target: [x + stats.range + 1, y] });
    case 7:
      return { order: { type: 'hold', unitId: enemy?.id ?? 'ghost' }, consumesUnit: false };
    case 8:
      return { order: { type: 'hold', unitId: 'ghost', side }, consumesUnit: false };
    case 9:
      return own({ type: 'ability', unitId: unit.id });
    case 10:
      return own({ type: 'shoot', unitId: unit.id, target: [x + 0.5, y] });
    default:
      return own({ type: 'move', unitId: unit.id, path: [[-1, y]] });
  }
}
