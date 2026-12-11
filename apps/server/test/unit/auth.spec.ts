import { describe, expect, it, vi } from 'vitest';
import { AuthService, LOGIN_LIMIT } from '../../src/domain/auth';
import { DomainError } from '../../src/domain/errors';
import {
  FakeAccessTokens,
  FakeClock,
  MemoryAttemptLimiter,
  MemoryRefreshTokenRepository,
  MemoryUserRepository,
  RecordingLogger,
  fakeCrypto,
  plainHasher,
} from './fakes';

const PASSWORD = 'motdepasse-solide';

async function setup() {
  const clock = new FakeClock();
  const users = new MemoryUserRepository();
  const tokens = new MemoryRefreshTokenRepository();
  const hasher = {
    hash: vi.fn((password: string) => plainHasher.hash(password)),
    verify: vi.fn((hash: string, password: string) => plainHasher.verify(hash, password)),
  };
  const crypto = fakeCrypto();
  const auth = new AuthService({
    users,
    tokens,
    hasher,
    accessTokens: new FakeAccessTokens(),
    limiter: new MemoryAttemptLimiter(clock),
    crypto,
    clock,
    logger: new RecordingLogger(),
    refreshTtlMs: 7 * 24 * 3600_000,
  });
  const alice = await auth.register({
    username: 'alice',
    email: ' Alice@Example.TEST ',
    password: PASSWORD,
  });
  return { clock, users, tokens, hasher, crypto, auth, alice };
}

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (e: unknown) => (e instanceof DomainError ? e.code : String(e)),
  );

describe('inscription et connexion', () => {
  it("normalise l'e-mail et ne stocke que le hash du mot de passe", async () => {
    const t = await setup();
    expect(t.alice.email).toBe('alice@example.test');
    expect(t.alice.passwordHash).toBe(`plain:${PASSWORD}`);
    const session = await t.auth.login(
      { email: 'ALICE@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    expect(session.user).toEqual({ id: t.alice.id, username: 'alice' });
    expect(session.expiresIn).toBe(900);
  });

  it('stocke le jeton de rafraîchissement haché, jamais en clair', async () => {
    const t = await setup();
    const session = await t.auth.login(
      { email: 'alice@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    const stored = [...t.tokens.tokens.values()];
    expect(stored).toHaveLength(1);
    expect(stored[0]!.tokenHash).toBe(t.crypto.sha256(session.refreshToken));
    expect(JSON.stringify(stored)).not.toContain(session.refreshToken);
  });

  it('refuse un pseudo ou un e-mail déjà pris', async () => {
    const t = await setup();
    expect(
      await code(
        t.auth.register({ username: 'alice', email: 'x@example.test', password: PASSWORD }),
      ),
    ).toBe('conflict');
    expect(
      await code(
        t.auth.register({ username: 'bob', email: 'ALICE@example.test', password: PASSWORD }),
      ),
    ).toBe('conflict');
  });

  it('même réponse et même coût de hachage pour un e-mail inconnu que pour un mauvais mot de passe', async () => {
    const t = await setup();
    expect(
      await code(
        t.auth.login({ email: 'alice@example.test', password: 'faux-mot-de-passe' }, '1.1.1.1'),
      ),
    ).toBe('invalid_credentials');
    expect(
      await code(
        t.auth.login({ email: 'inconnu@example.test', password: 'faux-mot-de-passe' }, '1.1.1.1'),
      ),
    ).toBe('invalid_credentials');
    expect(t.hasher.verify).toHaveBeenCalledTimes(2);
  });

  it('refuse la connexion d’un compte banni ou supprimé', async () => {
    const t = await setup();
    t.users.users.get(t.alice.id)!.bannedAt = new Date();
    expect(
      await code(t.auth.login({ email: 'alice@example.test', password: PASSWORD }, '1.1.1.1')),
    ).toBe('unauthorized');
    t.users.users.get(t.alice.id)!.bannedAt = null;
    await t.users.anonymize(t.alice.id, new Date(), 'deleted-x');
    expect(
      await code(t.auth.login({ email: 'alice@example.test', password: PASSWORD }, '1.1.1.1')),
    ).toBe('invalid_credentials');
  });
});

describe('force brute', () => {
  const fail = (t: Awaited<ReturnType<typeof setup>>, ip: string) =>
    code(t.auth.login({ email: 'alice@example.test', password: 'mauvais-mot-de-passe' }, ip));

  it('bloque 15 min après 5 échecs en une minute, même avec le bon mot de passe', async () => {
    const t = await setup();
    for (let i = 0; i < LOGIN_LIMIT.attempts; i++)
      expect(await fail(t, '1.1.1.1')).toBe('invalid_credentials');
    const blocked = t.auth.login({ email: 'alice@example.test', password: PASSWORD }, '1.1.1.1');
    await expect(blocked).rejects.toMatchObject({
      code: 'rate_limited',
      details: { retryAfterMs: LOGIN_LIMIT.blockMs },
    });
    t.clock.time += LOGIN_LIMIT.blockMs;
    expect(
      await code(t.auth.login({ email: 'alice@example.test', password: PASSWORD }, '1.1.1.1')),
    ).toBe('ok');
  });

  it('compte aussi les échecs par compte, quelle que soit l’IP', async () => {
    const t = await setup();
    for (let i = 0; i < LOGIN_LIMIT.attempts; i++) await fail(t, `10.0.0.${i}`);
    expect(
      await code(t.auth.login({ email: 'alice@example.test', password: PASSWORD }, '10.0.0.99')),
    ).toBe('rate_limited');
  });

  it('les échecs anciens sortent de la fenêtre d’une minute', async () => {
    const t = await setup();
    for (let i = 0; i < LOGIN_LIMIT.attempts - 1; i++) await fail(t, '1.1.1.1');
    t.clock.time += LOGIN_LIMIT.windowMs;
    await fail(t, '1.1.1.1');
    expect(
      await code(t.auth.login({ email: 'alice@example.test', password: PASSWORD }, '1.1.1.1')),
    ).toBe('ok');
  });
});

describe('rafraîchissement et déconnexion', () => {
  it('fait tourner le jeton à chaque usage', async () => {
    const t = await setup();
    const first = await t.auth.login(
      { email: 'alice@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    const second = await t.auth.refresh(first.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.user.id).toBe(t.alice.id);
    const third = await t.auth.refresh(second.refreshToken);
    expect(third.refreshToken).not.toBe(second.refreshToken);
  });

  it('un jeton réutilisé révoque toute sa famille', async () => {
    const t = await setup();
    const first = await t.auth.login(
      { email: 'alice@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    const second = await t.auth.refresh(first.refreshToken);
    expect(await code(t.auth.refresh(first.refreshToken))).toBe('unauthorized');
    expect(await code(t.auth.refresh(second.refreshToken))).toBe('unauthorized');
  });

  it('les autres sessions (autres familles) restent valides après un vol détecté', async () => {
    const t = await setup();
    const phone = await t.auth.login(
      { email: 'alice@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    const laptop = await t.auth.login(
      { email: 'alice@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    await t.auth.refresh(phone.refreshToken);
    await code(t.auth.refresh(phone.refreshToken));
    expect(await code(t.auth.refresh(laptop.refreshToken))).toBe('ok');
  });

  it('refuse un jeton expiré ou inconnu', async () => {
    const t = await setup();
    const session = await t.auth.login(
      { email: 'alice@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    expect(await code(t.auth.refresh('inconnu'))).toBe('unauthorized');
    t.clock.time += 7 * 24 * 3600_000;
    expect(await code(t.auth.refresh(session.refreshToken))).toBe('unauthorized');
  });

  it('la déconnexion révoque la famille, et seulement pour son propriétaire', async () => {
    const t = await setup();
    const bob = await t.auth.register({
      username: 'bob',
      email: 'bob@example.test',
      password: PASSWORD,
    });
    const session = await t.auth.login(
      { email: 'alice@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    await t.auth.logout(bob.id, session.refreshToken);
    expect(
      await code(
        t.auth.refresh(session.refreshToken).then((s) => t.auth.logout(t.alice.id, s.refreshToken)),
      ),
    ).toBe('ok');
    const again = await t.auth.login(
      { email: 'alice@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    await t.auth.logout(t.alice.id, again.refreshToken);
    expect(await code(t.auth.refresh(again.refreshToken))).toBe('unauthorized');
    await t.auth.logout(t.alice.id, undefined);
  });

  it('authentifie un jeton d’accès valide et refuse un compte supprimé', async () => {
    const t = await setup();
    const session = await t.auth.login(
      { email: 'alice@example.test', password: PASSWORD },
      '1.1.1.1',
    );
    expect((await t.auth.authenticate(session.accessToken)).id).toBe(t.alice.id);
    expect(await code(t.auth.authenticate('falsifié'))).toBe('unauthorized');
    await t.users.anonymize(t.alice.id, new Date(), 'deleted-x');
    expect(await code(t.auth.authenticate(session.accessToken))).toBe('unauthorized');
  });
});
