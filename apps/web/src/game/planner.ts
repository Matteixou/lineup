import {
  RULES,
  findPath,
  planningState,
  sameCell,
  validateOrder,
  type Cell,
  type GameMap,
  type GameState,
  type Order,
  type PlayerView,
  type RejectReason,
  type Unit,
} from '@lineup/engine';
import { statsOf } from './units';

export type Mode = 'move' | 'shoot' | 'ability';

export type PlanResult = { ok: true; order: Order } | { ok: false; reason: RejectReason };

/**
 * Aperçu des ordres (F10). Le client ne recode aucune règle : il appelle la validation du moteur
 * sur un état reconstruit depuis sa vue, qui rend le même verdict que le serveur (vérifié par les
 * tests par propriétés du moteur). Le serveur reste seul juge à la résolution.
 */
export class Planner {
  private readonly state: GameState;
  private readonly targetCache = new Map<string, Cell[]>();

  constructor(
    readonly map: GameMap,
    readonly view: PlayerView,
  ) {
    this.state = planningState(map, view);
  }

  /** Ordre que donnerait un clic sur `cell` avec l'unité et le mode choisis. */
  orderAt(unit: Unit, mode: Mode, cell: Cell): PlanResult {
    let candidate: Order;
    switch (mode) {
      case 'move': {
        const path = findPath(this.map, unit.pos, cell, statsOf(unit).move);
        if (!path || path.length === 0) {
          const farther = findPath(this.map, unit.pos, cell, this.map.width * this.map.height);
          return {
            ok: false,
            reason: farther && farther.length > 0 ? 'path_too_long' : 'invalid_path',
          };
        }
        candidate = { type: 'move', unitId: unit.id, path };
        break;
      }
      case 'shoot':
        candidate = { type: 'shoot', unitId: unit.id, target: cell };
        break;
      case 'ability':
        candidate = { type: 'ability', unitId: unit.id, target: cell };
        break;
    }
    const result = validateOrder(this.state, this.view.side, candidate);
    return result.ok ? { ok: true, order: result.order } : { ok: false, reason: result.reason };
  }

  /** Toutes les cases où l'ordre serait accepté : les cases mises en surbrillance. */
  targets(unit: Unit, mode: Mode): Cell[] {
    // La vue ne change pas pendant la vie d'un planificateur : le calcul est fait une fois.
    const key = `${unit.id}:${mode}`;
    const cached = this.targetCache.get(key);
    if (cached) return cached;
    const out = this.computeTargets(unit, mode);
    this.targetCache.set(key, out);
    return out;
  }

  private computeTargets(unit: Unit, mode: Mode): Cell[] {
    const out: Cell[] = [];
    for (let y = 0; y < this.map.height; y++) {
      for (let x = 0; x < this.map.width; x++) {
        const cell: Cell = [x, y];
        if (mode === 'move' && sameCell(cell, unit.pos)) continue;
        if (this.orderAt(unit, mode, cell).ok) out.push(cell);
      }
    }
    return out;
  }

  /** Trajet affiché pour un ordre : celui du déplacement, ou celui que le moteur prendra au sprint. */
  pathOf(unit: Unit, order: Order): Cell[] {
    if (order.type === 'move') return [...order.path];
    if (order.type === 'ability' && order.target && statsOf(unit).ability === 'sprint') {
      return (
        findPath(this.map, unit.pos, order.target, statsOf(unit).move + RULES.sprintBonus) ?? []
      );
    }
    return [];
  }
}

/** Case visée par un ordre (arrivée, cible du tir ou de la capacité). */
export function orderTarget(order: Order): Cell | null {
  switch (order.type) {
    case 'move':
      return order.path[order.path.length - 1] ?? null;
    case 'shoot':
      return order.target;
    case 'ability':
      return order.target ?? null;
    case 'hold':
      return null;
  }
}
