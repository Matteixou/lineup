import {
  createInitialState,
  viewFor,
  type GameMap,
  type GameState,
  type PlayerView,
  type Side,
} from '@lineup/engine';
import type { MatchFound, TurnResolved, TurnStart } from '@lineup/protocol';
import carrefourJson from '../../../maps/carrefour.json';

export const map = carrefourJson as unknown as GameMap;

export const initialState = (): GameState => createInitialState({ map, seed: 7n });

export const initialView = (side: Side): PlayerView => viewFor(initialState(), side);

export function found(side: Side = 'A', over: Partial<MatchFound> = {}): MatchFound {
  return {
    matchId: 'm1',
    side,
    ranked: false,
    opponent: { username: 'adversaire', elo: 1000 },
    map,
    readyDeadline: 11_000,
    serverNow: 1_000,
    ...over,
  };
}

export function turnStart(view: PlayerView, over: Partial<TurnStart> = {}): TurnStart {
  return { matchId: 'm1', turn: view.turn, deadline: 31_000, serverNow: 1_000, view, ...over };
}

export function resolved(view: PlayerView, over: Partial<TurnResolved> = {}): TurnResolved {
  return {
    matchId: 'm1',
    turn: view.turn - 1,
    events: [],
    view,
    score: view.score,
    rejected: [],
    ...over,
  };
}
