import {
  abilityArea,
  type Cell,
  type GameMap,
  type Order,
  type PlayerView,
  type RejectReason,
  type Side,
  type Unit,
} from '@lineup/engine';
import type { MatchState } from './match-state';
import { orderTarget, type Mode, type Planner } from './planner';
import { statsOf } from './units';

/** Tracé d'un ordre sur le plateau : trajet, cible et zone d'effet. */
export interface OrderMark {
  unitId: string;
  kind: 'move' | 'shoot' | 'sprint' | 'reveal' | 'smoke';
  from: Cell;
  path: Cell[];
  target: Cell | null;
  area: Cell[];
}

/** Tout ce que le plateau affiche, calculé sans PixiJS pour être testé. */
export interface BoardScene {
  map: GameMap;
  side: Side;
  view: PlayerView;
  selected: string | null;
  mode: Mode;
  /** Cases où l'ordre en cours serait accepté. */
  targets: Cell[];
  /** Ordres déjà donnés ce tour-ci. */
  orders: OrderMark[];
  /** Aperçu de l'ordre que donnerait la case survolée ou visée au clavier (F10). */
  preview: { cell: Cell; mark: OrderMark | null; reason: RejectReason | null } | null;
  cursor: Cell | null;
  /** Les ordres peuvent encore être modifiés. */
  editable: boolean;
}

export function markFor(
  map: GameMap,
  planner: Planner,
  unit: Unit,
  order: Order,
): OrderMark | null {
  const target = orderTarget(order);
  switch (order.type) {
    case 'hold':
      return null;
    case 'move':
      return {
        unitId: unit.id,
        kind: 'move',
        from: unit.pos,
        path: [...order.path],
        target,
        area: [],
      };
    case 'shoot':
      return { unitId: unit.id, kind: 'shoot', from: unit.pos, path: [], target, area: [] };
    case 'ability': {
      const ability = statsOf(unit).ability;
      if (ability === 'sprint') {
        return {
          unitId: unit.id,
          kind: 'sprint',
          from: unit.pos,
          path: planner.pathOf(unit, order),
          target,
          area: [],
        };
      }
      return {
        unitId: unit.id,
        kind: ability,
        from: unit.pos,
        path: [],
        target,
        area: target ? abilityArea(map, ability, target) : [],
      };
    }
  }
}

export function buildScene(
  match: MatchState,
  planner: Planner | null,
  focus: Cell | null,
  showCursor: boolean,
): BoardScene | null {
  const { view, map } = match;
  if (!view) return null;
  const editable = match.phase === 'planning' && !match.locked.mine;
  const unit = view.myUnits.find((u) => u.id === match.selected) ?? null;

  const orders: OrderMark[] = [];
  if (planner) {
    for (const u of view.myUnits) {
      const order = match.orders[u.id];
      const mark = order ? markFor(map, planner, u, order) : null;
      if (mark) orders.push(mark);
    }
  }

  let targets: Cell[] = [];
  let preview: BoardScene['preview'] = null;
  if (editable && planner && unit) {
    targets = planner.targets(unit, match.mode);
    if (focus) {
      const result = planner.orderAt(unit, match.mode, focus);
      preview = result.ok
        ? { cell: focus, mark: markFor(map, planner, unit, result.order), reason: null }
        : { cell: focus, mark: null, reason: result.reason };
    }
  }

  return {
    map,
    side: match.side,
    view,
    selected: match.selected,
    mode: match.mode,
    targets,
    orders,
    preview,
    cursor: showCursor ? match.cursor : null,
    editable,
  };
}
