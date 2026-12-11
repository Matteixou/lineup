import {
  API_PREFIX,
  type AuthResponse,
  type LoginBody,
  type MeResponse,
  type Problem,
  type PublicUser,
  type RegisterBody,
} from '@lineup/protocol';

/** Session en mémoire seulement : le jeton d'accès n'est jamais écrit dans le stockage du navigateur. */
export interface Session {
  accessToken: string;
  /** Expiration du jeton d'accès (epoch ms, horloge locale). */
  expiresAt: number;
  user: PublicUser;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Problem | null,
    readonly retryAfterS: number | null,
  ) {
    super(problem?.detail ?? problem?.title ?? `HTTP ${status}`);
    this.name = 'ApiError';
  }

  /** Erreurs de validation renvoyées par le serveur, par champ. */
  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const e of this.problem?.errors ?? []) out[e.path] ??= e.message;
    return out;
  }
}

/** Le serveur est injoignable (réseau, redémarrage) : rien à voir avec la session. */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super('réseau indisponible', { cause });
    this.name = 'NetworkError';
  }
}

export interface ApiDeps {
  fetch: typeof fetch;
  now: () => number;
  /** Web Locks API : sérialise le rafraîchissement entre les onglets du même navigateur. */
  locks: LockManager | null;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

const REFRESH_LOCK = 'lineup-auth-refresh';
/** Marge avant expiration à laquelle le jeton d'accès est renouvelé. */
const REFRESH_MARGIN_MS = 60_000;

const browserDeps = (): ApiDeps => ({
  fetch: globalThis.fetch.bind(globalThis),
  now: () => Date.now(),
  locks: typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : null,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
});

interface RequestOptions {
  body?: unknown;
  /** Envoie le jeton d'accès, et retente une fois après un rafraîchissement sur un 401. */
  auth?: boolean;
}

/**
 * Client de l'API REST. Il garde la session en mémoire et la renouvelle avant expiration.
 *
 * Le jeton de rafraîchissement est à usage unique, dans un cookie partagé par les onglets :
 * deux rafraîchissements simultanés avec le même cookie seraient pris pour un vol, et le serveur
 * révoquerait toute la session. D'où un seul rafraîchissement à la fois dans l'onglet, et un
 * verrou entre onglets : le second part après le premier, avec le cookie déjà renouvelé.
 */
export class ApiClient {
  private session: Session | null = null;
  private refreshing: Promise<Session | null> | null = null;
  private timer: unknown = null;
  private readonly listeners = new Set<(session: Session | null) => void>();
  private readonly deps: ApiDeps;

  constructor(deps: Partial<ApiDeps> = {}) {
    this.deps = { ...browserDeps(), ...deps };
  }

  get accessToken(): string | null {
    return this.session?.accessToken ?? null;
  }

  get user(): PublicUser | null {
    return this.session?.user ?? null;
  }

  onSessionChange(listener: (session: Session | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Nouvelle session à partir du cookie. `null` si le cookie est absent, expiré ou révoqué. */
  refresh(): Promise<Session | null> {
    this.refreshing ??= this.refreshAcrossTabs().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  async register(body: RegisterBody): Promise<void> {
    await this.request('POST', '/auth/register', { body });
  }

  async login(body: LoginBody): Promise<Session> {
    const auth = await this.request<AuthResponse>('POST', '/auth/login', { body });
    return this.open(auth);
  }

  async logout(): Promise<void> {
    try {
      await this.request('POST', '/auth/logout', { auth: true });
    } finally {
      this.setSession(null);
    }
  }

  me(): Promise<MeResponse> {
    return this.request<MeResponse>('GET', '/me', { auth: true });
  }

  async deleteAccount(): Promise<void> {
    await this.request('DELETE', '/me', { auth: true });
    this.setSession(null);
  }

  async request<T = undefined>(
    method: string,
    path: string,
    { body, auth = false }: RequestOptions = {},
  ): Promise<T> {
    let response = await this.send(method, path, body, auth);
    if (response.status === 401 && auth && this.session) {
      const renewed = await this.refresh();
      if (renewed) response = await this.send(method, path, body, auth);
    }
    return parse<T>(response);
  }

  private async send(
    method: string,
    path: string,
    body: unknown,
    auth: boolean,
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    const token = this.accessToken;
    if (auth && token) headers.authorization = `Bearer ${token}`;
    try {
      return await this.deps.fetch(`${API_PREFIX}${path}`, {
        method,
        headers,
        credentials: 'same-origin',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw new NetworkError(error);
    }
  }

  private async refreshAcrossTabs(): Promise<Session | null> {
    const run = async (): Promise<Session | null> => {
      const response = await this.send('POST', '/auth/refresh', undefined, false);
      if (response.status === 401) {
        this.setSession(null);
        return null;
      }
      return this.open(await parse<AuthResponse>(response));
    };
    const { locks } = this.deps;
    return locks ? locks.request(REFRESH_LOCK, run) : run();
  }

  private open(auth: AuthResponse): Session {
    const session: Session = {
      accessToken: auth.accessToken,
      expiresAt: this.deps.now() + auth.expiresIn * 1000,
      user: auth.user,
    };
    this.setSession(session);
    return session;
  }

  private setSession(session: Session | null): void {
    this.session = session;
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
    if (session) {
      const delay = Math.max(5_000, session.expiresAt - this.deps.now() - REFRESH_MARGIN_MS);
      this.timer = this.deps.setTimer(() => {
        // Échec réseau : la prochaine requête refusée (401) retentera le rafraîchissement.
        this.refresh().catch(() => undefined);
      }, delay);
    }
    for (const listener of this.listeners) listener(session);
  }
}

async function parse<T>(response: Response): Promise<T> {
  if (response.ok) {
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
  let problem: Problem | null;
  try {
    problem = (await response.json()) as Problem;
  } catch {
    problem = null;
  }
  const retryAfter = Number(response.headers.get('retry-after'));
  throw new ApiError(
    response.status,
    problem,
    Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
  );
}

export const api = new ApiClient();
