/** API REST sur une vraie base PostgreSQL et un vrai Redis : cas nominaux et erreurs. */
import type {
  AuthResponse,
  DemoAccounts,
  MeResponse,
  Problem,
  PublicProfile,
} from '@lineup/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScriptClient } from '../../scripts/script-client';
import { startHarness, type Harness } from './harness';

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

const expectProblem = (
  result: { status: number; body: unknown; headers: Headers },
  status: number,
) => {
  expect(result.status).toBe(status);
  expect(result.headers.get('content-type')).toContain('application/problem+json');
  expect(result.body).toMatchObject({
    type: 'about:blank',
    status,
    title: expect.any(String) as string,
  });
};

describe('POST /auth/register (F01)', () => {
  it('crée un compte : 201, hash Argon2id (OWASP) en base, e-mail normalisé', async () => {
    const c = h.client();
    const result = await c.register();
    expect(result.status).toBe(201);
    expect(result.body).toEqual({
      id: expect.any(String) as string,
      username: c.credentials.username,
    });
    const row = await h.server.prisma.user.findUniqueOrThrow({ where: { id: result.body.id } });
    expect(row.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(row.elo).toBe(1000);
    expect(row.email).toBe(c.credentials.email.toLowerCase());
  });

  it('400 sur un corps invalide, avec le détail par champ', async () => {
    const c = h.client();
    const result = await c.request<Problem>('POST', '/auth/register', {
      body: { username: 'a<b>', email: 'pas-un-email', password: 'court', role: 'admin' },
    });
    expectProblem(result, 400);
    const paths = result.body.errors?.map((e) => e.path) ?? [];
    expect(paths).toEqual(expect.arrayContaining(['username', 'email', 'password']));
  });

  it('409 si le pseudo ou l’e-mail est déjà pris', async () => {
    const c = h.client();
    await c.register();
    const sameName = new ScriptClient(h.url, {
      ...c.credentials,
      email: `autre${c.credentials.email}`,
    });
    const nameTaken = await sameName.request<Problem>('POST', '/auth/register', {
      body: sameName.credentials,
    });
    expectProblem(nameTaken, 409);
    expect(nameTaken.body.errors?.map((e) => e.path)).toEqual(['username']);
    const sameEmail = new ScriptClient(h.url, {
      ...c.credentials,
      username: `${c.credentials.username.slice(0, 15)}bis`,
      email: c.credentials.email.toUpperCase(),
    });
    const emailTaken = await sameEmail.request<Problem>('POST', '/auth/register', {
      body: sameEmail.credentials,
    });
    expectProblem(emailTaken, 409);
    expect(emailTaken.body.errors?.map((e) => e.path)).toEqual(['email']);
  });
});

describe('POST /auth/login (F02)', () => {
  it('renvoie un JWT d’accès et pose le cookie de rafraîchissement httpOnly, SameSite=Strict', async () => {
    const c = h.client();
    await c.register();
    const result = await c.request<AuthResponse>('POST', '/auth/login', {
      body: { email: c.credentials.email, password: c.credentials.password },
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      tokenType: 'Bearer',
      expiresIn: 900,
      user: { username: c.credentials.username },
    });
    expect(result.body.accessToken.split('.')).toHaveLength(3);
    const cookie = result.headers.getSetCookie().find((v) => v.startsWith('lineup_rt='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    expect(cookie).not.toContain(result.body.accessToken);
  });

  it('401 sur un mauvais mot de passe ou un e-mail inconnu (même message)', async () => {
    const c = h.client();
    await c.register();
    const wrong = await c.request<Problem>('POST', '/auth/login', {
      body: { email: c.credentials.email, password: 'mauvais-mot-de-passe' },
    });
    const unknown = await c.request<Problem>('POST', '/auth/login', {
      body: { email: 'personne@example.test', password: 'mauvais-mot-de-passe' },
    });
    expectProblem(wrong, 401);
    expectProblem(unknown, 401);
    expect(wrong.body.detail).toBe(unknown.body.detail);
  });

  it('429 avec Retry-After après 5 échecs, même avec le bon mot de passe', async () => {
    const c = h.client();
    await c.register();
    for (let i = 0; i < 5; i++) {
      await c.request('POST', '/auth/login', {
        body: { email: c.credentials.email, password: 'mauvais-mot-de-passe' },
      });
    }
    const blocked = await c.login();
    expectProblem(blocked, 429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(14 * 60);
  });
});

describe('POST /auth/refresh et /auth/logout', () => {
  it('fait tourner le jeton ; un ancien jeton rejoué révoque toute la famille', async () => {
    const c = await h.client().signUp();
    const stolen = c.refreshCookie!;
    const renewed = await c.request<AuthResponse>('POST', '/auth/refresh', { cookie: true });
    expect(renewed.status).toBe(200);
    expect(c.refreshCookie).not.toBe(stolen);
    const legit = c.refreshCookie!;

    c.refreshCookie = stolen;
    expectProblem(await c.request('POST', '/auth/refresh', { cookie: true }), 401);
    c.refreshCookie = legit;
    expectProblem(await c.request('POST', '/auth/refresh', { cookie: true }), 401);
  });

  it('401 sans cookie', async () => {
    expectProblem(await h.client().request('POST', '/auth/refresh'), 401);
  });

  it('la déconnexion exige le jeton d’accès, révoque la session et efface le cookie', async () => {
    const c = await h.client().signUp();
    expectProblem(await c.request('POST', '/auth/logout', { cookie: true }), 401);
    const cookie = c.refreshCookie!;
    const out = await c.request('POST', '/auth/logout', { auth: true, cookie: true });
    expect(out.status).toBe(204);
    expect(out.headers.getSetCookie().some((v) => v.startsWith('lineup_rt=;'))).toBe(true);
    c.refreshCookie = cookie;
    expectProblem(await c.request('POST', '/auth/refresh', { cookie: true }), 401);
  });
});

describe('GET /me et /users/{username} (F03)', () => {
  it('donne le profil privé, puis 401 sans jeton ou avec un jeton falsifié', async () => {
    const c = await h.client().signUp();
    const me = await c.request<MeResponse>('GET', '/me', { auth: true });
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({
      username: c.credentials.username,
      email: c.credentials.email,
      elo: 1000,
      role: 'player',
      stats: { played: 0, wins: 0, losses: 0, draws: 0 },
      activeMatchId: null,
    });
    expectProblem(await c.request('GET', '/me'), 401);
    const forged = `${c.accessToken!.slice(0, -4)}AAAA`;
    expectProblem(
      await c.request('GET', '/me', { headers: { authorization: `Bearer ${forged}` } }),
      401,
    );
  });

  it('donne le profil public sans e-mail, 404 pour un inconnu', async () => {
    const c = await h.client().signUp();
    const profile = await c.request<PublicProfile>('GET', `/users/${c.credentials.username}`);
    expect(profile.status).toBe(200);
    expect(profile.body).toEqual({
      username: c.credentials.username,
      elo: 1000,
      createdAt: expect.any(String) as string,
      stats: { played: 0, wins: 0, losses: 0, draws: 0 },
    });
    expectProblem(await c.request('GET', '/users/inconnu'), 404);
  });
});

describe('DELETE /me (F04, RGPD)', () => {
  it("efface l'e-mail et le hash, neutralise le pseudo et coupe l'accès", async () => {
    const c = await h.client().signUp();
    const id = c.userId!;
    const cookie = c.refreshCookie!;
    expect((await c.request('DELETE', '/me', { auth: true })).status).toBe(204);

    const row = await h.server.prisma.user.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ email: null, passwordHash: null, username: `deleted-${id}` });
    expect(row.deletedAt).toBeInstanceOf(Date);
    expect(await h.server.prisma.refreshToken.count({ where: { userId: id } })).toBe(0);

    expectProblem(await c.request('GET', '/me', { auth: true }), 401);
    expectProblem(await c.login(), 401);
    c.refreshCookie = cookie;
    expectProblem(await c.request('POST', '/auth/refresh', { cookie: true }), 401);
    expectProblem(await c.request('GET', `/users/${c.credentials.username}`), 404);
    // Le pseudo et l'e-mail sont de nouveau libres.
    expect((await new ScriptClient(h.url, c.credentials).register()).status).toBe(201);
  });

  it('401 sans jeton', async () => {
    expectProblem(await h.client().request('DELETE', '/me'), 401);
  });
});

describe('comptes de démo (livrables)', () => {
  it('404 tant que DEMO_PASSWORD est absent', async () => {
    expectProblem(await h.client().request('GET', '/demo'), 404);
  });

  it('créés au démarrage, annoncés par GET /demo, utilisables et impossibles à supprimer', async () => {
    await h.close();
    const password = 'mot-de-passe-demo-test';
    h = await startHarness({ demoPassword: password });
    const demo = await h.client().request<DemoAccounts>('GET', '/demo');
    expect(demo.status).toBe(200);
    expect(demo.body).toEqual({
      accounts: [
        { username: 'demo1', email: 'demo1@lineup.example' },
        { username: 'demo2', email: 'demo2@lineup.example' },
      ],
      password,
    });

    for (const account of demo.body.accounts) {
      const c = new ScriptClient(h.url, { ...account, password });
      expect((await c.login()).status).toBe(200);
      expectProblem(await c.request('DELETE', '/me', { auth: true }), 403);
    }
    // Un second démarrage ne recrée rien.
    await h.close();
    h = await startHarness({ demoPassword: password });
    expect(
      await h.server.prisma.user.count({ where: { username: { in: ['demo1', 'demo2'] } } }),
    ).toBe(2);
  });
});

describe('transverse', () => {
  it('GET /openapi.json documente chaque route REST, qui existe bien', async () => {
    const result = await h.client().request<{
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
    }>('GET', '/openapi.json');
    expect(result.status).toBe(200);
    expect(result.body.openapi).toBe('3.1.0');
    const documented = Object.entries(result.body.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => ({
        method: method.toUpperCase() as 'GET',
        url: `/api/v1${path.replace(/\{(\w+)\}/g, ':$1')}`,
      })),
    );
    // Autant de routes que d'appels api.get/post/delete dans http-app.ts.
    expect(documented).toHaveLength(10);
    for (const route of documented) {
      expect(h.server.http.hasRoute(route), `${route.method} ${route.url}`).toBe(true);
    }
  });

  it('GET /health vérifie la base et Redis', async () => {
    const result = await h.client().request('GET', '/health');
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ status: 'ok', database: true, redis: true });
  });

  it('en-têtes de sécurité (helmet) : CSP sans unsafe-inline, HSTS, nosniff', async () => {
    const result = await h.client().request('GET', '/health');
    const csp = result.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(result.headers.get('strict-transport-security')).toContain('max-age=');
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('404 au format problem+json pour une route inconnue', async () => {
    expectProblem(await h.client().request('GET', '/nulle-part'), 404);
  });

  it('ne journalise ni mot de passe, ni jeton, ni e-mail', async () => {
    const c = await h.client().signUp();
    await c.request('GET', '/me', { auth: true });
    const logs = JSON.stringify(h.logs);
    expect(logs).not.toContain(c.credentials.password);
    expect(logs).not.toContain(c.accessToken!);
    expect(logs).not.toContain(c.refreshCookie!.split('=')[1]!);
    expect(logs).not.toContain(c.credentials.email);
  });
});
