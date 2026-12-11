import type { Cell, GameMap, Order, PlayerView, Side, TurnEvent } from '@lineup/engine';
import type {
  MatchEnd,
  MatchFound,
  MatchOpponentDisconnected,
  MatchSnapshot,
  Opponent,
  RejectedOwnOrder,
  TurnOpponentLocked,
  TurnResolved,
  TurnStart,
} from '@lineup/protocol';
import type { Mode } from './planner';
import { fromScreen, toScreen } from './units';

/**
 * État d'une partie côté client, mis à jour par une fonction pure (`matchReducer`) à partir des
 * messages du serveur et des actions du joueur. Le rendu (React et PixiJS) n'en est qu'une vue.
 *
 * Pendant l'animation d'un tour, les messages suivants (`turn:start`, `match:end`…) arrivent déjà :
 * ils attendent dans `pending` et sont appliqués quand l'animation se termine.
 */
export type Phase = 'loading' | 'planning' | 'resolving' | 'ended';

export interface TurnLog {
  turn: number;
  events: TurnEvent[];
  rejected: RejectedOwnOrder[];
}

export interface Animation {
  turn: number;
  events: TurnEvent[];
  before: PlayerView;
  after: PlayerView;
}

export interface MatchState {
  matchId: string;
  side: Side;
  ranked: boolean;
  map: GameMap;
  opponent: Opponent;
  /** `match:ready` envoyé et accepté. */
  ready: boolean;
  phase: Phase;
  turn: number;
  /** Échéance en heure du serveur (epoch ms). */
  deadline: number | null;
  /** Heure du serveur moins heure locale, mesurée à la réception du dernier message daté. */
  clockOffset: number;
  /** Vue affichée : celle d'avant le tour pendant son animation. */
  view: PlayerView | null;
  locked: { mine: boolean; opponent: boolean };
  orders: Record<string, Order>;
  selected: string | null;
  mode: Mode;
  /** Case visée au clavier, en coordonnées de la carte. */
  cursor: Cell;
  animation: Animation | null;
  pending: MatchAction[];
  log: TurnLog[];
  /** Ordres refusés au dernier tour résolu. */
  rejected: RejectedOwnOrder[];
  /** Fin du délai de grâce de l'adversaire déconnecté (heure locale, epoch ms). */
  opponentAwayUntil: number | null;
  end: MatchEnd | null;
}

export type MatchAction =
  | { type: 'found'; payload: MatchFound; receivedAt: number }
  | { type: 'snapshot'; payload: MatchSnapshot; receivedAt: number }
  | { type: 'readyAcked' }
  | { type: 'turnStart'; payload: TurnStart; receivedAt: number }
  | { type: 'opponentLocked'; payload: TurnOpponentLocked }
  | { type: 'resolved'; payload: TurnResolved }
  | { type: 'animationDone' }
  | { type: 'opponentDisconnected'; payload: MatchOpponentDisconnected; receivedAt: number }
  | { type: 'opponentReconnected' }
  | { type: 'end'; payload: MatchEnd }
  /** Ordres acceptés pour `turn` : l'acquittement peut arriver après le début du tour suivant. */
  | { type: 'lockedMine'; turn: number }
  | { type: 'select'; unitId: string }
  | { type: 'mode'; mode: Mode }
  | { type: 'order'; order: Order }
  | { type: 'clearOrder'; unitId: string }
  | { type: 'cursor'; cell: Cell }
  | { type: 'cursorBy'; dx: number; dy: number };

/** Messages du serveur qui attendent la fin d'une animation en cours. */
const DEFERRED = new Set<MatchAction['type']>(['turnStart', 'opponentLocked', 'resolved', 'end']);

function firstAlive(view: PlayerView | null, previous: string | null): string | null {
  const units = view?.myUnits ?? [];
  if (previous && units.some((u) => u.id === previous)) return previous;
  return units[0]?.id ?? null;
}

function startPlanning(state: MatchState, turn: number, view: PlayerView): MatchState {
  const selected = firstAlive(view, state.selected);
  const unit = view.myUnits.find((u) => u.id === selected);
  return {
    ...state,
    phase: 'planning',
    turn,
    view,
    locked: { mine: false, opponent: false },
    orders: {},
    selected,
    mode: 'move',
    cursor: unit ? [unit.pos[0], unit.pos[1]] : state.cursor,
  };
}

export function createMatchState(found: MatchFound, receivedAt: number): MatchState {
  const center: Cell = [Math.floor(found.map.width / 2), Math.floor(found.map.height / 2)];
  return {
    matchId: found.matchId,
    side: found.side,
    ranked: found.ranked,
    map: found.map,
    opponent: found.opponent,
    ready: false,
    phase: 'loading',
    turn: 0,
    deadline: found.readyDeadline,
    clockOffset: found.serverNow - receivedAt,
    view: null,
    locked: { mine: false, opponent: false },
    orders: {},
    selected: null,
    mode: 'move',
    cursor: center,
    animation: null,
    pending: [],
    log: [],
    rejected: [],
    opponentAwayUntil: null,
    end: null,
  };
}

/** État reconstruit après une reconnexion : la vue courante, sans animation (F14). */
export function stateFromSnapshot(
  snapshot: MatchSnapshot,
  receivedAt: number,
  previous: MatchState | null,
): MatchState {
  const same = previous?.matchId === snapshot.matchId ? previous : null;
  const base: MatchState = {
    matchId: snapshot.matchId,
    side: snapshot.side,
    ranked: snapshot.ranked,
    map: snapshot.map,
    opponent: snapshot.opponent,
    ready: snapshot.ready,
    phase: 'loading',
    turn: snapshot.turn,
    deadline: snapshot.deadline,
    clockOffset: snapshot.serverNow - receivedAt,
    view: snapshot.view,
    locked: { mine: false, opponent: false },
    orders: {},
    selected: same?.selected ?? null,
    mode: 'move',
    cursor: same?.cursor ?? [0, 0],
    animation: null,
    pending: [],
    log: same?.log ?? [],
    rejected: same?.rejected ?? [],
    opponentAwayUntil: null,
    end: null,
  };
  if (snapshot.phase === 'waiting_ready') return base;
  const planning = startPlanning(base, snapshot.turn, snapshot.view);
  // Des ordres validés avant la coupure restent validés : on garde ceux encore affichés.
  return {
    ...planning,
    locked: snapshot.locked,
    orders: snapshot.locked.mine && same?.turn === snapshot.turn ? same.orders : {},
  };
}

export function matchReducer(state: MatchState, action: MatchAction): MatchState {
  if (state.animation && DEFERRED.has(action.type)) {
    return { ...state, pending: [...state.pending, action] };
  }
  switch (action.type) {
    case 'found':
      return createMatchState(action.payload, action.receivedAt);

    case 'snapshot':
      return stateFromSnapshot(action.payload, action.receivedAt, state);

    case 'readyAcked':
      return { ...state, ready: true };

    case 'turnStart': {
      if (state.phase === 'ended') return state;
      const next = startPlanning(state, action.payload.turn, action.payload.view);
      return {
        ...next,
        deadline: action.payload.deadline,
        clockOffset: action.payload.serverNow - action.receivedAt,
      };
    }

    case 'opponentLocked':
      return action.payload.turn === state.turn
        ? { ...state, locked: { ...state.locked, opponent: true } }
        : state;

    case 'resolved': {
      const { payload } = action;
      const log = [
        ...state.log,
        { turn: payload.turn, events: payload.events, rejected: payload.rejected },
      ];
      if (!state.view) return { ...state, view: payload.view, log, rejected: payload.rejected };
      return {
        ...state,
        phase: 'resolving',
        deadline: null,
        log,
        rejected: payload.rejected,
        animation: {
          turn: payload.turn,
          events: payload.events,
          before: state.view,
          after: payload.view,
        },
      };
    }

    case 'animationDone': {
      if (!state.animation) return state;
      const after: MatchState = {
        ...state,
        view: state.animation.after,
        animation: null,
        pending: [],
      };
      return state.pending.reduce(matchReducer, after);
    }

    case 'opponentDisconnected':
      return { ...state, opponentAwayUntil: action.receivedAt + action.payload.graceMs };

    case 'opponentReconnected':
      return { ...state, opponentAwayUntil: null };

    case 'end':
      return {
        ...state,
        phase: 'ended',
        deadline: null,
        end: action.payload,
        opponentAwayUntil: null,
        view: state.view ? { ...state.view, score: action.payload.score } : null,
      };

    case 'lockedMine':
      return action.turn === state.turn
        ? { ...state, locked: { ...state.locked, mine: true } }
        : state;

    case 'select': {
      const unit = state.view?.myUnits.find((u) => u.id === action.unitId);
      if (!unit) return state;
      return { ...state, selected: unit.id, mode: 'move', cursor: [unit.pos[0], unit.pos[1]] };
    }

    case 'mode':
      return { ...state, mode: action.mode };

    case 'order':
      if (state.phase !== 'planning' || state.locked.mine) return state;
      return { ...state, orders: { ...state.orders, [action.order.unitId]: action.order } };

    case 'clearOrder': {
      if (state.phase !== 'planning' || state.locked.mine) return state;
      const orders = Object.fromEntries(
        Object.entries(state.orders).filter(([unitId]) => unitId !== action.unitId),
      );
      return { ...state, orders };
    }

    case 'cursor':
      return { ...state, cursor: [action.cell[0], action.cell[1]] };

    case 'cursorBy': {
      // Les flèches suivent l'écran du joueur, qui peut voir le plateau tourné.
      const [sx, sy] = toScreen(state.map, state.side, state.cursor);
      const moved: Cell = [
        Math.min(state.map.width - 1, Math.max(0, sx + action.dx)),
        Math.min(state.map.height - 1, Math.max(0, sy + action.dy)),
      ];
      return { ...state, cursor: fromScreen(state.map, state.side, moved) };
    }
  }
}

/** Secondes restantes avant l'échéance, d'après l'horloge du serveur. */
export function secondsLeft(
  state: Pick<MatchState, 'deadline' | 'clockOffset'>,
  localNow: number,
): number | null {
  if (state.deadline === null) return null;
  return Math.max(0, Math.ceil((state.deadline - (localNow + state.clockOffset)) / 1000));
}

/** Ordres à envoyer : une liste d'au plus un ordre par unité vivante. */
export function ordersToSend(state: MatchState): Order[] {
  const alive = new Set(state.view?.myUnits.map((u) => u.id) ?? []);
  return Object.values(state.orders).filter((o) => alive.has(o.unitId));
}
