/**
 * API REST /api/v1 (cahier des charges, section 7). Erreurs au format RFC 9457.
 * Les corps sont validés par les schémas Zod de @lineup/protocol.
 */
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import {
  API_PREFIX,
  LoginBody,
  RegisterBody,
  type AuthResponse,
  type DemoAccounts,
  type Problem,
} from '@lineup/protocol';
import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import { z } from 'zod';
import type { AccountService } from '../../domain/account';
import type { AuthService, Session } from '../../domain/auth';
import { DomainError, type DomainErrorCode } from '../../domain/errors';
import { openApiDocument } from './openapi';
import type { UserRecord } from '../../domain/ports';

export const REFRESH_COOKIE = 'lineup_rt';
const REFRESH_COOKIE_PATH = `${API_PREFIX}/auth`;

export interface HttpDeps {
  logger: FastifyBaseLogger;
  auth: AuthService;
  account: AccountService;
  /** Sonde de santé : base et Redis. */
  health: () => Promise<{ database: boolean; redis: boolean }>;
  newRequestId: () => string;
  /** Comptes de démo annoncés sur l'écran de connexion ; null si DEMO_PASSWORD est absent. */
  demo?: DemoAccounts | null;
  /** Métriques Prometheus, servies hors de /api : Caddy ne relaie pas /metrics. */
  metrics?: { contentType: string; render: () => Promise<string> };
  options: { corsOrigin: string; cookieSecure: boolean; trustProxy: boolean };
}

const STATUS: Record<DomainErrorCode, number> = {
  invalid_payload: 400,
  unauthorized: 401,
  invalid_credentials: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  not_in_match: 409,
  wrong_phase: 409,
  wrong_turn: 409,
  already_submitted: 409,
  deadline_passed: 409,
  already_in_queue: 409,
  not_in_queue: 409,
  already_in_match: 409,
  internal: 500,
};

const TITLES: Record<number, string> = {
  400: 'Requête invalide',
  401: 'Authentification requise',
  403: 'Accès refusé',
  404: 'Ressource introuvable',
  409: 'Conflit',
  429: 'Trop de requêtes',
  500: 'Erreur interne',
  503: 'Service indisponible',
};

function problem(
  reply: FastifyReply,
  status: number,
  detail: string,
  extra: Partial<Problem> = {},
): FastifyReply {
  const body: Problem = {
    type: 'about:blank',
    title: TITLES[status] ?? 'Erreur',
    status,
    detail,
    instance: reply.request.url,
    ...extra,
  };
  return reply.status(status).type('application/problem+json').send(body);
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  throw new ValidationError(
    result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}

class ValidationError extends Error {
  constructor(readonly errors: { path: string; message: string }[]) {
    super('Corps de requête invalide.');
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    user: UserRecord | null;
  }
}

export async function buildHttpApp(deps: HttpDeps): Promise<FastifyInstance> {
  const { auth, account, options } = deps;
  const app = Fastify({
    loggerInstance: deps.logger,
    trustProxy: options.trustProxy,
    genReqId: deps.newRequestId,
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
    bodyLimit: 64 * 1024,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      // Aucune source 'unsafe-inline' (cahier des charges, section 8) : les styles aussi.
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
  });
  await app.register(cors, { origin: options.corsOrigin, credentials: true });
  await app.register(cookie);
  app.decorateRequest('user', null);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ValidationError) {
      return problem(reply, 400, error.message, { errors: error.errors });
    }
    if (error instanceof DomainError) {
      const status = STATUS[error.code];
      if (error.details.retryAfterMs !== undefined) {
        void reply.header('Retry-After', Math.ceil(error.details.retryAfterMs / 1000));
      }
      // Un conflit nomme le champ en cause, pour que le formulaire l'affiche au bon endroit.
      const { field } = error.details;
      return problem(
        reply,
        status,
        error.message,
        field ? { errors: [{ path: field, message: error.message }] } : {},
      );
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return problem(reply, status, (error as Error).message);
    }
    request.log.error({ err: error }, 'erreur non gérée');
    return problem(reply, 500, 'Erreur interne du serveur.');
  });
  app.setNotFoundHandler((request, reply) =>
    problem(reply, 404, `Aucune route ${request.method} ${request.url}.`),
  );

  /** Garde des routes authentifiées : Bearer JWT, compte rechargé depuis la base. */
  const requireUser = async (request: FastifyRequest): Promise<void> => {
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new DomainError('unauthorized', "Jeton d'accès manquant.");
    request.user = await auth.authenticate(token);
  };
  const currentUser = (request: FastifyRequest): UserRecord => {
    if (!request.user) throw new DomainError('unauthorized', 'Authentification requise.');
    return request.user;
  };

  const sendSession = (reply: FastifyReply, session: Session): AuthResponse => {
    void reply.setCookie(REFRESH_COOKIE, session.refreshToken, {
      httpOnly: true,
      secure: options.cookieSecure,
      sameSite: 'strict',
      path: REFRESH_COOKIE_PATH,
      expires: session.refreshExpiresAt,
    });
    return {
      accessToken: session.accessToken,
      tokenType: 'Bearer',
      expiresIn: session.expiresIn,
      user: session.user,
    };
  };
  const clearSession = (reply: FastifyReply): void => {
    void reply.clearCookie(REFRESH_COOKIE, {
      httpOnly: true,
      secure: options.cookieSecure,
      sameSite: 'strict',
      path: REFRESH_COOKIE_PATH,
    });
  };

  app.register(
    (api, _opts, done) => {
      api.post('/auth/register', async (request, reply) => {
        const body = parseBody(RegisterBody, request.body);
        const user = await auth.register(body);
        return reply.status(201).send({ id: user.id, username: user.username });
      });

      api.post('/auth/login', async (request, reply) => {
        const body = parseBody(LoginBody, request.body);
        return sendSession(reply, await auth.login(body, request.ip));
      });

      api.post('/auth/refresh', async (request, reply) => {
        const raw = request.cookies[REFRESH_COOKIE];
        if (!raw) throw new DomainError('unauthorized', 'Session expirée : reconnectez-vous.');
        try {
          return sendSession(reply, await auth.refresh(raw));
        } catch (error) {
          clearSession(reply);
          throw error;
        }
      });

      api.post('/auth/logout', { preHandler: requireUser }, async (request, reply) => {
        await auth.logout(currentUser(request).id, request.cookies[REFRESH_COOKIE]);
        clearSession(reply);
        return reply.status(204).send();
      });

      api.get('/me', { preHandler: requireUser }, (request) =>
        account.profile(currentUser(request)),
      );

      api.delete('/me', { preHandler: requireUser }, async (request, reply) => {
        await account.delete(currentUser(request).id);
        clearSession(reply);
        return reply.status(204).send();
      });

      api.get('/users/:username', (request) => {
        const { username } = parseBody(z.object({ username: z.string().max(64) }), request.params);
        return account.publicProfile(username);
      });

      const document = openApiDocument();
      api.get('/openapi.json', () => document);

      api.get('/demo', async (_request, reply) => {
        if (!deps.demo) {
          throw new DomainError('not_found', 'Pas de compte de démonstration sur ce serveur.');
        }
        return reply.send(deps.demo);
      });

      api.get('/health', async (_request, reply) => {
        const checks = await deps.health();
        const ok = checks.database && checks.redis;
        return reply.status(ok ? 200 : 503).send({ status: ok ? 'ok' : 'degraded', ...checks });
      });

      done();
    },
    { prefix: API_PREFIX },
  );

  const { metrics } = deps;
  if (metrics) {
    // Lu toutes les 15 s par Prometheus : journalisé seulement en cas de problème.
    app.get('/metrics', { logLevel: 'warn' }, async (_request, reply) =>
      reply.type(metrics.contentType).send(await metrics.render()),
    );
  }

  return app;
}
