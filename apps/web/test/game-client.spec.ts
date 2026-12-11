import type { MeResponse } from '@lineup/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { GameClient } from '../src/client/game-client';
import { initialAppState, type AppState } from '../src/client/store';
import { NetworkError, type ApiClient } from '../src/net/api';
import type { LineupSocket } from '../src/net/realtime';
import { found, initialView, map, turnStart } from './fixtures';

type Handler = (...args: unknown[]) => void;

/** Socket factice : enregistre les émissions et répond selon `acks`. */
class FakeSocket {
  readonly handlers = new Map<string, Handler>();
  readonly emitted: { event: string; payload: unknown }[] = [];
  acks: Record<string, (payload: unknown) => unknown> = {};
  connects = 0;

  on(event: string, handler: Handler) {
    this.handlers.set(event, handler);
    return this;
  }
  removeAllListeners() {
    this.handlers.clear();
    return this;
  }
  connect() {
    this.connects++;
    this.fire('connect');
    return this;
  }
  disconnect() {
    return this;
  }
  timeout() {
    return {
      emitWithAck: (event: string, payload: unknown) => {
        this.emitted.push({ event, payload });
        return Promise.resolve(this.acks[event]?.(payload) ?? { ok: true });
      },
    };
  }
  fire(event: string, ...args: unknown[]) {
    this.handlers.get(event)?.(...args);
  }
  events() {
    return this.emitted.map((e) => e.event);
  }
}

const profile = (over: Partial<MeResponse> = {}): MeResponse => ({
  id: 'u1',
  username: 'alice',
  email: 'alice@example.test',
  elo: 1000,
  role: 'player',
  createdAt: '2026-12-01T00:00:00.000Z',
  stats: { played: 0, wins: 0, losses: 0, draws: 0 },
  activeMatchId: null,
  ...over,
});

function setup(options: { session?: boolean; me?: MeResponse } = {}) {
  const store = createStore<AppState>(() => initialAppState);
  const socket = new FakeSocket();
  let token: string | null = options.session === false ? null : 'jeton';
  const api = {
    get accessToken() {
      return token;
    },
    onSessionChange: () => () => undefined,
    refresh: vi.fn(() =>
      Promise.resolve(token ? { accessToken: token, expiresAt: 0, user: {} } : null),
    ),
    me: vi.fn(() => Promise.resolve(options.me ?? profile())),
    login: vi.fn(() => {
      token = 'jeton';
      return Promise.resolve();
    }),
    logout: vi.fn(() => Promise.resolve()),
  };
  const client = new GameClient(
    api as unknown as ApiClient,
    store,
    () => socket as unknown as LineupSocket,
    () => 10_000,
  );
  return { client, store, socket, api, setToken: (t: string | null) => (token = t) };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('GameClient', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sans cookie de session, affiche la connexion', async () => {
    const { client, store, socket } = setup({ session: false });
    await client.boot();
    expect(store.getState().status).toBe('anonymous');
    expect(socket.connects).toBe(0);
  });

  it('serveur injoignable : écran hors ligne et nouvel essai programmé', async () => {
    vi.useFakeTimers();
    const { client, store, api } = setup();
    api.refresh.mockRejectedValueOnce(new NetworkError(new TypeError('Failed to fetch')));
    await client.boot();
    expect(store.getState().status).toBe('offline');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(store.getState().status).toBe('ready');
  });

  it('reprend la partie en cours après un rechargement de page (F14)', async () => {
    const { client, store, socket } = setup({ me: profile({ activeMatchId: 'm1' }) });
    socket.acks['match:resume'] = () => ({
      ok: true,
      data: {
        matchId: 'm1',
        side: 'A',
        ranked: true,
        phase: 'planning',
        turn: 1,
        deadline: 40_000,
        serverNow: 12_000,
        view: initialView('A'),
        map,
        opponent: { username: 'bob', elo: 1000 },
        ready: true,
        locked: { mine: false, opponent: true },
      },
    });
    await client.boot();
    await flush();
    expect(socket.emitted[0]).toEqual({ event: 'match:resume', payload: { matchId: 'm1' } });
    const match = store.getState().match;
    expect(match?.phase).toBe('planning');
    expect(match?.locked.opponent).toBe(true);
    expect(match?.clockOffset).toBe(2_000);
  });

  it('revient dans la file après une coupure du socket', async () => {
    const { client, store, socket } = setup();
    socket.acks['queue:join'] = () => ({
      ok: true,
      data: { position: 1, waitedMs: 0, eloRange: 50 },
    });
    await client.boot();
    await client.joinQueue(true);
    expect(store.getState().queue).toEqual({
      ranked: true,
      status: { position: 1, waitedMs: 0, eloRange: 50 },
    });

    socket.fire('disconnect', 'transport close');
    expect(store.getState().connection).toBe('reconnecting');
    socket.fire('connect');
    await flush();
    expect(socket.events()).toEqual(['queue:join', 'queue:join']);
    expect(socket.emitted[1]?.payload).toEqual({ ranked: true });
    expect(store.getState().notice?.text).toMatch(/de nouveau dans la file/);
  });

  it('passe de la file à la partie, et ignore les messages d’une autre partie', async () => {
    const { client, store, socket } = setup();
    await client.boot();
    await client.joinQueue(false);
    socket.fire('match:found', found('A', { serverNow: 10_500 }));
    expect(store.getState().queue).toBeNull();
    expect(store.getState().match?.clockOffset).toBe(500);

    socket.fire('turn:start', turnStart(initialView('A'), { matchId: 'autre' }));
    expect(store.getState().match?.phase).toBe('loading');
    socket.fire('turn:start', turnStart(initialView('A')));
    expect(store.getState().match?.phase).toBe('planning');
  });

  it('envoie match:ready une fois, puis les ordres du tour', async () => {
    const { client, store, socket } = setup();
    await client.boot();
    socket.fire('match:found', found('A'));
    await client.ready();
    await client.ready();
    expect(store.getState().match?.ready).toBe(true);
    socket.fire('turn:start', turnStart(initialView('A')));
    client.dispatch({ type: 'order', order: { type: 'hold', unitId: 'A-scout' } });
    await client.submitOrders();
    expect(socket.events()).toEqual(['match:ready', 'turn:orders']);
    expect(socket.emitted[1]?.payload).toEqual({
      matchId: 'm1',
      turn: 1,
      orders: [{ type: 'hold', unitId: 'A-scout' }],
    });
    expect(store.getState().match?.locked.mine).toBe(true);
  });

  it('une réponse à queue:join arrivée après match:found ne remet pas la file en recherche', async () => {
    const { client, store, socket } = setup();
    await client.boot();
    socket.acks['queue:join'] = () => {
      // Le second joueur arrivé est apparié avant de recevoir la réponse à son entrée en file.
      socket.fire('match:found', found('B'));
      return { ok: true, data: { position: 1, waitedMs: 0, eloRange: 50 } };
    };
    await client.joinQueue(false);
    expect(store.getState().match?.side).toBe('B');
    expect(store.getState().queue).toBeNull();

    client.leaveMatch();
    expect(store.getState().queue).toBeNull();
  });

  it('un acquittement arrivé après le début du tour suivant ne verrouille pas ce tour', async () => {
    const { client, store, socket } = setup();
    await client.boot();
    socket.fire('match:found', found('A'));
    socket.fire('turn:start', turnStart(initialView('A')));
    socket.acks['turn:orders'] = () => {
      // Le serveur résout le tour et démarre le suivant avant de répondre.
      socket.fire('turn:start', turnStart({ ...initialView('A'), turn: 2 }));
      return { ok: true };
    };
    await client.submitOrders();
    expect(store.getState().match?.turn).toBe(2);
    expect(store.getState().match?.locked.mine).toBe(false);

    socket.acks['turn:orders'] = () => ({
      ok: false,
      error: { code: 'wrong_turn', message: 'tour terminé' },
    });
    socket.fire('turn:start', turnStart({ ...initialView('A'), turn: 3 }));
    const late = client.submitOrders();
    socket.fire('turn:start', turnStart({ ...initialView('A'), turn: 4 }));
    await late;
    expect(store.getState().notice).toBeNull();
  });

  it('jeton refusé à la connexion du socket : un rafraîchissement, puis la déconnexion', async () => {
    const { client, store, socket, api, setToken } = setup();
    await client.boot();
    socket.fire('connect_error', new Error('unauthorized'));
    await flush();
    expect(api.refresh).toHaveBeenCalledTimes(2);
    expect(socket.connects).toBe(2);

    setToken(null);
    socket.fire('connect_error', new Error('unauthorized'));
    await flush();
    socket.fire('connect_error', new Error('unauthorized'));
    await flush();
    expect(store.getState().status).toBe('anonymous');
  });
});
