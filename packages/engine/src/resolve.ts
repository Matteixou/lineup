import { RULES, UNIT_STATS } from './config';
import { cellKey, copyCell } from './grid';
import { indexMap, isCover } from './map';
import { abilityArea, canShootAt, findPath, validateOrder } from './orders';
import { objectiveStates, smokeKeys } from './vision';
import {
  SIDES,
  otherSide,
  type Cell,
  type Effect,
  type GameState,
  type MatchResult,
  type Order,
  type RejectedOrder,
  type Score,
  type Side,
  type TurnEvent,
  type TurnOrders,
  type TurnOutcome,
  type Unit,
  type UnitId,
} from './types';

/**
 * Résout un tour et renvoie le nouvel état. Fonction pure : l'état d'entrée n'est jamais modifié.
 * Pour les événements (animation) et les ordres rejetés (journalisation), voir `resolveTurnWithEvents`.
 */
export function resolveTurn(state: GameState, orders: TurnOrders): GameState {
  return resolveTurnWithEvents(state, orders).state;
}

/**
 * Résolution complète, dans l'ordre fixe du cahier des charges :
 * capacités → déplacements simultanés → tirs → morts → objectifs → fin de partie.
 */
export function resolveTurnWithEvents(state: GameState, orders: TurnOrders): TurnOutcome {
  if (state.result.status !== 'in_progress') {
    throw new Error('resolveTurn : la partie est terminée');
  }
  const turn = state.turn;
  const { accepted, rejected } = collectOrders(state, orders);
  const events: TurnEvent[] = [];
  const units = state.units.map((u) => ({ ...u }));
  const effects: Effect[] = state.effects.map((e) => ({ ...e }));
  const plannedMoves = new Map<UnitId, Cell[]>();

  // 1. Capacités
  for (const unit of units) {
    const order = accepted.get(unit.id);
    if (order?.type !== 'ability' || !order.target) continue;
    const stats = UNIT_STATS[unit.cls];
    unit.abilityReadyTurn = turn + stats.cooldown;
    const target = copyCell(order.target);
    if (stats.ability === 'sprint') {
      const path = findPath(state.map, unit.pos, target, stats.move + RULES.sprintBonus) ?? [];
      plannedMoves.set(unit.id, path);
      events.push(abilityEvent(unit, 'sprint', target, []));
    } else {
      const cells = abilityArea(state.map, stats.ability, target);
      const duration = stats.ability === 'smoke' ? RULES.smokeDuration : RULES.revealDuration;
      effects.push({
        kind: stats.ability,
        side: unit.side,
        unitId: unit.id,
        cells,
        lastTurn: turn + duration,
      });
      events.push(abilityEvent(unit, stats.ability, target, cells));
    }
  }

  // 2. Déplacements simultanés
  for (const unit of units) {
    const order = accepted.get(unit.id);
    if (order?.type === 'move') plannedMoves.set(unit.id, order.path.map(copyCell));
  }
  resolveMoves(state, units, plannedMoves, events);

  // 3. Tirs, sur les positions après déplacement, avec les fumigènes de ce tour
  const smoke = smokeKeys({ ...state, effects });
  const idx = indexMap(state.map);
  const occupant = new Map<number, Unit>(units.map((u) => [cellKey(idx.width, u.pos), u]));
  for (const shooter of units) {
    const order = accepted.get(shooter.id);
    if (order?.type !== 'shoot') continue;
    const target = copyCell(order.target);
    const base = { side: shooter.side, unitId: shooter.id };
    if (!canShootAt(state.map, smoke, shooter.pos, target)) {
      events.push({ type: 'blocked', ...base, action: 'shoot', at: copyCell(shooter.pos), target });
      continue;
    }
    const victim = occupant.get(cellKey(idx.width, target));
    const hit = victim !== undefined && victim.side !== shooter.side;
    events.push({ type: 'shot', ...base, from: copyCell(shooter.pos), target, hit });
    if (!hit) continue;
    const damage = UNIT_STATS[shooter.cls].damage;
    const covered = isCover(idx, victim.pos);
    const amount = covered ? Math.floor((damage * (100 - RULES.coverReductionPct)) / 100) : damage;
    victim.hp = Math.max(0, victim.hp - amount);
    events.push({
      type: 'damaged',
      side: victim.side,
      unitId: victim.id,
      at: copyCell(victim.pos),
      amount,
      hp: victim.hp,
      covered,
    });
  }

  // 4. Morts, retirées après tous les tirs
  const survivors: Unit[] = [];
  for (const unit of units) {
    if (unit.hp > 0) survivors.push(unit);
    else events.push({ type: 'killed', side: unit.side, unitId: unit.id, at: copyCell(unit.pos) });
  }

  // 5. Contrôle des objectifs
  const score: Score = { ...state.score };
  for (const zone of objectiveStates({ ...state, units: survivors })) {
    if (zone.controlledBy === null) continue;
    score[zone.controlledBy] += 1;
    events.push({ type: 'captured', zone: zone.id, side: zone.controlledBy });
  }

  const next: GameState = {
    ...state,
    turn: turn + 1,
    units: survivors,
    effects: effects.filter((e) => e.lastTurn > turn),
    score,
    result: { status: 'in_progress' },
  };
  next.result = evaluateResult(next, turn);
  return { state: next, events, rejected };
}

/** Abandon (ou absence de plus de 60 s, décidée par le serveur) : l'autre camp gagne. */
export function forfeit(state: GameState, side: Side): GameState {
  if (state.result.status !== 'in_progress') throw new Error('forfeit : la partie est terminée');
  return { ...state, result: { status: 'finished', reason: 'forfeit', winner: otherSide(side) } };
}

function abilityEvent(
  unit: Unit,
  ability: 'sprint' | 'reveal' | 'smoke',
  target: Cell,
  cells: Cell[],
): TurnEvent {
  return {
    type: 'ability',
    ability,
    side: unit.side,
    unitId: unit.id,
    from: copyCell(unit.pos),
    target,
    cells: cells.map(copyCell),
  };
}

/** Valide les ordres des deux camps ; un ordre en double ou invalide est remplacé par « tenir ». */
function collectOrders(
  state: GameState,
  orders: TurnOrders,
): { accepted: Map<UnitId, Order>; rejected: RejectedOrder[] } {
  const accepted = new Map<UnitId, Order>();
  const rejected: RejectedOrder[] = [];
  for (const side of SIDES) {
    const list: unknown = orders[side] ?? [];
    if (!Array.isArray(list)) {
      rejected.push({ side, order: list, reason: 'malformed' });
      continue;
    }
    const seen = new Set<UnitId>();
    for (const raw of list as unknown[]) {
      const unitId = (raw as { unitId?: unknown } | null)?.unitId;
      const own =
        typeof unitId === 'string' && state.units.some((u) => u.id === unitId && u.side === side);
      if (own && seen.has(unitId)) {
        rejected.push({ side, order: raw, reason: 'duplicate' });
        continue;
      }
      if (own) seen.add(unitId);
      const result = validateOrder(state, side, raw);
      if (result.ok) accepted.set(result.unit.id, result.order);
      else rejected.push({ side, order: raw, reason: result.reason });
    }
  }
  return { accepted, rejected };
}

/**
 * Déplacements simultanés : seule la case d'arrivée compte. Toutes les unités en mouvement qui
 * finiraient sur une case déjà visée ou occupée restent sur place, et l'on recommence jusqu'à
 * stabilité (une unité renvoyée chez elle peut bloquer celle qui visait sa case).
 */
function resolveMoves(
  state: GameState,
  units: Unit[],
  planned: ReadonlyMap<UnitId, Cell[]>,
  events: TurnEvent[],
): void {
  const width = state.map.width;
  // Tableaux indexés comme `units` : case de départ, case d'arrivée, et état du mouvement.
  const origin = units.map((u) => cellKey(width, u.pos));
  const dest = [...origin];
  const moving = units.map(() => false);
  const bounced = units.map(() => false);
  units.forEach((unit, i) => {
    const path = planned.get(unit.id);
    const last = path?.[path.length - 1];
    if (!last || cellKey(width, last) === origin[i]) return;
    dest[i] = cellKey(width, last);
    moving[i] = true;
  });
  for (let changed = true; changed;) {
    changed = false;
    const byCell = new Map<number, number[]>();
    dest.forEach((k, i) => {
      const list = byCell.get(k);
      if (list) list.push(i);
      else byCell.set(k, [i]);
    });
    for (const indexes of byCell.values()) {
      if (indexes.length < 2) continue;
      for (const i of indexes) {
        if (!moving[i]) continue;
        moving[i] = false;
        bounced[i] = true;
        dest[i] = origin[i] ?? -1;
        changed = true;
      }
    }
  }
  units.forEach((unit, i) => {
    const path = planned.get(unit.id);
    const last = path?.[path.length - 1];
    if (!path || !last) return;
    const base = { side: unit.side, unitId: unit.id };
    if (bounced[i]) {
      events.push({
        type: 'blocked',
        ...base,
        action: 'move',
        at: copyCell(unit.pos),
        target: copyCell(last),
      });
    } else if (moving[i]) {
      events.push({
        type: 'moved',
        ...base,
        from: copyCell(unit.pos),
        to: copyCell(last),
        path: path.map(copyCell),
      });
      unit.pos = copyCell(last);
    }
  });
}

const totalHp = (state: GameState, side: Side): number =>
  state.units.reduce((sum, u) => (u.side === side ? sum + u.hp : sum), 0);

/** Fin de partie, évaluée dans l'ordre : élimination, objectifs, limite de tours. */
function evaluateResult(state: GameState, resolvedTurn: number): MatchResult {
  const aliveA = state.units.some((u) => u.side === 'A');
  const aliveB = state.units.some((u) => u.side === 'B');
  if (!aliveA && !aliveB) return { status: 'finished', reason: 'draw' };
  if (!aliveA) return { status: 'finished', reason: 'elimination', winner: 'B' };
  if (!aliveB) return { status: 'finished', reason: 'elimination', winner: 'A' };

  const objectivesReached =
    state.score.A >= RULES.pointsToWin || state.score.B >= RULES.pointsToWin;
  if (!objectivesReached && resolvedTurn < RULES.maxTurns) return { status: 'in_progress' };

  const reason = objectivesReached ? 'objectives' : 'turn_limit';
  if (state.score.A !== state.score.B) {
    return { status: 'finished', reason, winner: state.score.A > state.score.B ? 'A' : 'B' };
  }
  const hpA = totalHp(state, 'A');
  const hpB = totalHp(state, 'B');
  if (hpA !== hpB) return { status: 'finished', reason, winner: hpA > hpB ? 'A' : 'B' };
  return { status: 'finished', reason: 'draw' };
}
