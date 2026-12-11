/**
 * Comptes et sessions (F01, F02) : inscription, connexion, rafraîchissement avec rotation,
 * déconnexion, authentification des requêtes et des sockets.
 *
 * - Jeton d'accès JWT de 15 min, gardé en mémoire par le client.
 * - Jeton de rafraîchissement opaque en cookie httpOnly, stocké haché. Il tourne à chaque usage ;
 *   présenter un jeton déjà utilisé révoque toute sa famille (vol de jeton probable).
 * - Force brute : 5 échecs par minute, par IP et par compte, puis blocage de 15 min.
 */
import { DomainError } from './errors';
import type {
  AccessTokens,
  AttemptLimiter,
  Clock,
  Crypto,
  Logger,
  PasswordHasher,
  RefreshTokenRepository,
  UserRecord,
  UserRepository,
} from './ports';

export const LOGIN_LIMIT = { attempts: 5, windowMs: 60_000, blockMs: 15 * 60_000 } as const;

export interface Session {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: { id: string; username: string };
}

export interface AuthDeps {
  users: UserRepository;
  tokens: RefreshTokenRepository;
  hasher: PasswordHasher;
  accessTokens: AccessTokens;
  limiter: AttemptLimiter;
  crypto: Crypto;
  clock: Clock;
  logger: Logger;
  refreshTtlMs: number;
}

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const sessionExpired = (): DomainError =>
  new DomainError('unauthorized', 'Session expirée : reconnectez-vous.');

export class AuthService {
  /** Hash factice vérifié quand l'e-mail est inconnu : même durée de réponse qu'un vrai échec. */
  private dummyHash: Promise<string> | null = null;

  constructor(private readonly deps: AuthDeps) {}

  async register(input: {
    username: string;
    email: string;
    password: string;
  }): Promise<UserRecord> {
    const passwordHash = await this.deps.hasher.hash(input.password);
    const user = await this.deps.users.create({
      username: input.username,
      email: normalizeEmail(input.email),
      passwordHash,
    });
    this.deps.logger.info({ userId: user.id }, 'compte créé');
    return user;
  }

  async login(input: { email: string; password: string }, ip: string): Promise<Session> {
    const { users, hasher, limiter, crypto, logger } = this.deps;
    const email = normalizeEmail(input.email);
    // Le compte est désigné par une empreinte : pas d'e-mail en clair dans les clés Redis.
    const ipKey = `ratelimit:${ip}:login`;
    const accountKey = `ratelimit:account:${crypto.sha256(email).slice(0, 32)}:login`;
    const blockedFor = Math.max(
      await limiter.blockedFor(ipKey),
      await limiter.blockedFor(accountKey),
    );
    if (blockedFor > 0) {
      throw new DomainError(
        'rate_limited',
        'Trop de tentatives de connexion : réessayez plus tard.',
        { retryAfterMs: blockedFor },
      );
    }

    const user = await users.findByEmail(email);
    const valid = user?.passwordHash
      ? await hasher.verify(user.passwordHash, input.password)
      : await this.burnTime(input.password);
    if (!user || !valid || user.deletedAt) {
      for (const key of [ipKey, accountKey]) {
        await limiter.recordFailure(
          key,
          LOGIN_LIMIT.attempts,
          LOGIN_LIMIT.windowMs,
          LOGIN_LIMIT.blockMs,
        );
      }
      logger.info({ ip }, 'échec de connexion');
      throw new DomainError('invalid_credentials', 'E-mail ou mot de passe incorrect.');
    }
    if (user.bannedAt) throw new DomainError('unauthorized', 'Ce compte est suspendu.');
    await limiter.reset(accountKey);
    logger.info({ userId: user.id }, 'connexion');
    return this.openSession(user, crypto.uuid());
  }

  /** Rotation : l'ancien jeton est révoqué, un nouveau est émis dans la même famille. */
  async refresh(rawToken: string): Promise<Session> {
    const { tokens, users, crypto, clock, logger } = this.deps;
    const record = await tokens.findByHash(crypto.sha256(rawToken));
    const now = new Date(clock.now());
    if (!record) throw sessionExpired();
    if (record.revokedAt || !(await tokens.revoke(record.id, now))) {
      await tokens.revokeFamily(record.familyId, now);
      logger.warn(
        { userId: record.userId, familyId: record.familyId },
        'jeton de rafraîchissement réutilisé : famille révoquée',
      );
      throw sessionExpired();
    }
    if (record.expiresAt <= now) throw sessionExpired();
    const user = await users.findById(record.userId);
    if (!user || user.deletedAt || user.bannedAt) {
      await tokens.revokeFamily(record.familyId, now);
      throw sessionExpired();
    }
    return this.openSession(user, record.familyId);
  }

  /** Révoque la famille du jeton de rafraîchissement présenté, s'il appartient à l'utilisateur. */
  async logout(userId: string, rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    const { tokens, crypto, clock, logger } = this.deps;
    const record = await tokens.findByHash(crypto.sha256(rawToken));
    if (record?.userId !== userId) return;
    await tokens.revokeFamily(record.familyId, new Date(clock.now()));
    logger.info({ userId }, 'déconnexion');
  }

  /** Vérifie un jeton d'accès et recharge l'utilisateur (un compte supprimé ou banni est refusé). */
  async authenticate(accessToken: string): Promise<UserRecord> {
    const claims = await this.deps.accessTokens.verify(accessToken);
    if (!claims) throw new DomainError('unauthorized', "Jeton d'accès invalide ou expiré.");
    const user = await this.deps.users.findById(claims.userId);
    if (!user || user.deletedAt || user.bannedAt) {
      throw new DomainError('unauthorized', 'Compte introuvable ou suspendu.');
    }
    return user;
  }

  private async openSession(user: UserRecord, familyId: string): Promise<Session> {
    const { tokens, accessTokens, crypto, clock, refreshTtlMs } = this.deps;
    const refreshToken = crypto.opaqueToken();
    const refreshExpiresAt = new Date(clock.now() + refreshTtlMs);
    await tokens.create({
      id: crypto.uuid(),
      userId: user.id,
      tokenHash: crypto.sha256(refreshToken),
      familyId,
      expiresAt: refreshExpiresAt,
    });
    const { token, expiresIn } = await accessTokens.sign({
      userId: user.id,
      username: user.username,
    });
    return {
      accessToken: token,
      expiresIn,
      refreshToken,
      refreshExpiresAt,
      user: { id: user.id, username: user.username },
    };
  }

  private async burnTime(password: string): Promise<false> {
    this.dummyHash ??= this.deps.hasher.hash(this.deps.crypto.opaqueToken());
    await this.deps.hasher.verify(await this.dummyHash, password);
    return false;
  }
}
