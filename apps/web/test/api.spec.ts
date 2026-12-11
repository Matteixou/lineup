import type { AuthResponse } from '@lineup/protocol';
import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError, NetworkError, type ApiDeps } from '../src/net/api';

const auth = (token: string): AuthResponse => ({
  accessToken: token,
  tokenType: 'Bearer',
  expiresIn: 900,
  user: { id: 'u1', username: 'alice', elo: 1000, role: 'player' } as AuthResponse['user'],
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const lockNames: string[] = [];
  const fetchMock = vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(handler(url, init));
  });
  const locks = {
    request: (name: string, run: () => Promise<unknown>) => {
      lockNames.push(name);
      return run();
    },
  } as unknown as LockManager;
  const deps: Partial<ApiDeps> = {
    fetch: fetchMock as unknown as typeof fetch,
    now: () => 0,
    locks,
    setTimer: () => 1,
    clearTimer: () => undefined,
  };
  return { api: new ApiClient(deps), calls, lockNames };
}

describe('ApiClient', () => {
  it('ne lance qu’un rafraîchissement à la fois, sous un verrou partagé entre onglets', async () => {
    let release: (r: Response) => void = () => undefined;
    const { api, calls, lockNames } = setup(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const first = api.refresh();
    const second = api.refresh();
    expect(first).toBe(second);
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    release(json(200, auth('t1')));
    expect((await first)?.accessToken).toBe('t1');
    expect(lockNames).toEqual(['lineup-auth-refresh']);
    expect(calls[0]?.url).toBe('/api/v1/auth/refresh');
    expect(calls[0]?.init.credentials).toBe('same-origin');
    expect(api.accessToken).toBe('t1');
  });

  it('renouvelle le jeton expiré puis rejoue la requête une seule fois', async () => {
    let meCalls = 0;
    const { api, calls } = setup((url, init) => {
      if (url.endsWith('/auth/login')) return json(200, auth('old'));
      if (url.endsWith('/auth/refresh')) return json(200, auth('new'));
      meCalls++;
      const header = (init.headers as Record<string, string>).authorization;
      return header === 'Bearer new'
        ? json(200, { username: 'alice' })
        : json(401, { status: 401 });
    });
    await api.login({ email: 'a@b.c', password: 'x' });
    await expect(api.me()).resolves.toEqual({ username: 'alice' });
    expect(meCalls).toBe(2);
    expect(calls.map((c) => c.url)).toEqual([
      '/api/v1/auth/login',
      '/api/v1/me',
      '/api/v1/auth/refresh',
      '/api/v1/me',
    ]);
  });

  it('oublie la session quand le cookie est refusé', async () => {
    const { api } = setup(() => json(401, { status: 401, title: 'Non authentifié' }));
    const changes: (string | null)[] = [];
    api.onSessionChange((s) => changes.push(s?.accessToken ?? null));
    await expect(api.refresh()).resolves.toBeNull();
    expect(changes).toEqual([null]);
    expect(api.accessToken).toBeNull();
  });

  it('distingue une panne réseau d’une erreur de l’API', async () => {
    const down = new ApiClient({
      fetch: () => Promise.reject(new TypeError('Failed to fetch')),
      locks: null,
      setTimer: () => 1,
      clearTimer: () => undefined,
    });
    await expect(down.refresh()).rejects.toBeInstanceOf(NetworkError);

    const { api } = setup(() =>
      json(
        429,
        { status: 429, title: 'Trop de requêtes', errors: [{ path: 'email', message: 'x' }] },
        { 'retry-after': '42' },
      ),
    );
    const error = await api.login({ email: 'a@b.c', password: 'x' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).retryAfterS).toBe(42);
    expect((error as ApiError).fieldErrors()).toEqual({ email: 'x' });
  });
});
