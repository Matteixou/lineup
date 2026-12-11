import type { MeResponse, QueueStatus } from '@lineup/protocol';
import { create } from 'zustand';
import type { MatchState } from '../game/match-state';

export type SessionStatus = 'booting' | 'offline' | 'anonymous' | 'ready';
export type ConnectionStatus = 'idle' | 'connecting' | 'online' | 'reconnecting';

export interface Notice {
  id: number;
  text: string;
  tone: 'info' | 'error';
}

export interface AppState {
  status: SessionStatus;
  profile: MeResponse | null;
  connection: ConnectionStatus;
  /** File d'attente rejointe ; `status` arrive avec l'acquittement puis toutes les 5 s. */
  queue: { ranked: boolean; status: QueueStatus | null } | null;
  match: MatchState | null;
  notice: Notice | null;
}

export const initialAppState: AppState = {
  status: 'booting',
  profile: null,
  connection: 'idle',
  queue: null,
  match: null,
  notice: null,
};

/** État global du client. Les composants le lisent ; seul `GameClient` l'écrit. */
export const useApp = create<AppState>(() => initialAppState);
