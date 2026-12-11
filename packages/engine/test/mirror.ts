import {
  RULES,
  canonicalJson,
  cellKey,
  otherSide,
  resolveTurnWithEvents,
  viewFor,
  type Cell,
  type Effect,
  type GameMap,
  type GameState,
  type MatchResult,
  type PlayerView,
  type Score,
  type TurnOrders,
  type TurnOutcome,
  type Unit,
  type ViewEffect,
} from '../src';

/**
 * Équité entre les camps : les cartes sont symétriques par rotation de 180°. Si l'on tourne la
 * position, échange les camps et tourne les ordres, la résolution doit donner exactement l'image
 * tournée du résultat d'origine. Toute règle qui avantage un camp casse cette propriété.
 */

const rot = (map: GameMap, c: Cell): Cell => [map.width - 1 - c[0], map.height - 1 - c[1]];
const swapId = (id: string): string =>
  id.startsWith('A-') ? `B-${id.slice(2)}` : id.startsWith('B-') ? `A-${id.slice(2)}` : id;
const swapScore = (s: Score): Score => ({ A: s.B, B: s.A });
const swapResult = (r: MatchResult): MatchResult =>
  r.status === 'finished' && r.reason !== 'draw' ? { ...r, winner: otherSide(r.winner) } : r;
const byId = (a: Unit, b: Unit) => (a.id < b.id ? -1 : 1);

const looksLikeCell = (v: unknown): v is Cell =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number');

function mirrorUnit(map: GameMap, u: Unit): Unit {
  return { ...u, id: swapId(u.id), side: otherSide(u.side), pos: rot(map, u.pos) };
}

function mirrorEffect(map: GameMap, e: Effect): Effect {
  return {
    ...e,
    side: otherSide(e.side),
    unitId: swapId(e.unitId),
    cells: e.cells.map((c) => rot(map, c)),
  };
}

export function mirrorState(s: GameState): GameState {
  return {
    ...s,
    units: s.units.map((u) => mirrorUnit(s.map, u)).sort(byId),
    effects: s.effects.map((e) => mirrorEffect(s.map, e)),
    score: swapScore(s.score),
    result: swapResult(s.result),
  };
}

/** Tourne un ordre ; les ordres malformés gardent leur forme (ils doivent rester refusés). */
function mirrorOrder(state: GameState, raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const order = { ...(raw as Record<string, unknown>) };
  const unitId = order.unitId;
  const unit = state.units.find((u) => u.id === unitId);
  if (typeof unitId === 'string') order.unitId = swapId(unitId);
  if (Array.isArray(order.path) && order.path.every(looksLikeCell)) {
    order.path = order.path.map((c) => rot(state.map, c));
  }
  if (looksLikeCell(order.target)) {
    const [x, y] = order.target;
    // Le fumigène vise le coin haut-gauche de sa zone : celui de la zone tournée est décalé.
    order.target =
      order.type === 'ability' && unit?.cls === 'sentinel'
        ? [state.map.width - RULES.smokeSize - x, state.map.height - RULES.smokeSize - y]
        : rot(state.map, [x, y]);
  }
  return order;
}

export function mirrorOrders(state: GameState, orders: TurnOrders): TurnOrders {
  const side = (list: readonly unknown[] | undefined) =>
    (list ?? []).map((o) => mirrorOrder(state, o));
  return { A: side(orders.B), B: side(orders.A) } as TurnOrders;
}

function mirrorView(map: GameMap, v: PlayerView): PlayerView {
  return {
    ...v,
    side: otherSide(v.side),
    myUnits: v.myUnits.map((u) => mirrorUnit(map, u)),
    visibleEnemies: v.visibleEnemies.map((u) => mirrorUnit(map, u)),
    visibleCells: v.visibleCells.map((c) => rot(map, c)),
    effects: v.effects.map((e) => ({
      ...e,
      side: otherSide(e.side),
      cells: e.cells.map((c) => rot(map, c)),
    })),
    objectives: v.objectives.map((o) => ({
      ...o,
      cells: o.cells.map((c) => rot(map, c)),
      controlledBy: o.controlledBy && otherSide(o.controlledBy),
    })),
    score: swapScore(v.score),
    result: swapResult(v.result),
  };
}

// Formes normalisées : l'ordre des listes et des cases ne compte pas.
function normalize(map: GameMap) {
  const cells = (list: readonly Cell[]) =>
    list.map((c) => cellKey(map.width, c)).sort((a, b) => a - b);
  const units = (list: readonly Unit[]) => [...list].sort(byId);
  const effects = (list: readonly (Effect | ViewEffect)[]) =>
    list.map((e) => canonicalJson({ ...e, cells: cells(e.cells) })).sort();
  return {
    state: (s: GameState) =>
      canonicalJson({ ...s, map: null, units: units(s.units), effects: effects(s.effects) }),
    view: (v: PlayerView) =>
      canonicalJson({
        ...v,
        myUnits: units(v.myUnits),
        visibleEnemies: units(v.visibleEnemies),
        visibleCells: cells(v.visibleCells),
        effects: effects(v.effects),
        objectives: v.objectives
          .map((o) =>
            canonicalJson({ id: null, cells: cells(o.cells), controlledBy: o.controlledBy }),
          )
          .sort(),
      }),
  };
}

/** Renvoie une description de l'écart, ou `null` si le tour tourné donne bien le résultat tourné. */
export function mirrorMismatch(
  state: GameState,
  orders: TurnOrders,
  outcome: TurnOutcome,
): string | null {
  const norm = normalize(state.map);
  const mirrored = resolveTurnWithEvents(mirrorState(state), mirrorOrders(state, orders));
  if (norm.state(mirrored.state) !== norm.state(mirrorState(outcome.state))) {
    return `état : ${norm.state(mirrored.state)}\n≠ ${norm.state(mirrorState(outcome.state))}`;
  }
  const rejected = (o: TurnOutcome, side: 'A' | 'B') =>
    o.rejected.filter((r) => r.side === side).length;
  if (
    rejected(mirrored, 'A') !== rejected(outcome, 'B') ||
    rejected(mirrored, 'B') !== rejected(outcome, 'A')
  ) {
    return 'nombre d’ordres rejetés différent';
  }
  for (const side of ['A', 'B'] as const) {
    const expected = norm.view(mirrorView(state.map, viewFor(outcome.state, side)));
    const actual = norm.view(viewFor(mirrored.state, otherSide(side)));
    if (expected !== actual) return `vue de ${otherSide(side)} : ${actual}\n≠ ${expected}`;
  }
  return null;
}
