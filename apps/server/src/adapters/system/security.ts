/** Hachage des mots de passe (Argon2id) et jetons d'accès (JWT HS256). */
import { hash, verify } from '@node-rs/argon2';
import { SignJWT, errors, jwtVerify } from 'jose';
import type { AccessClaims, AccessTokens, PasswordHasher } from '../../domain/ports';

/**
 * Argon2id, paramètres OWASP : 19 Mio de mémoire, 2 itérations, 1 fil.
 * L'algorithme par défaut de @node-rs/argon2 est Argon2id (vérifié par un test sur le préfixe).
 */
export const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const argon2Hasher: PasswordHasher = {
  hash: (password) => hash(password, ARGON2_OPTIONS),
  verify: async (hashed, password) => {
    try {
      return await verify(hashed, password);
    } catch {
      return false; // hash illisible : refus, jamais d'exception vers le client
    }
  },
};

const ISSUER = 'lineup';
const AUDIENCE = 'lineup';

export class JwtAccessTokens implements AccessTokens {
  private readonly key: Uint8Array;

  constructor(
    secret: string,
    private readonly ttlSeconds: number,
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  async sign(claims: AccessClaims): Promise<{ token: string; expiresIn: number }> {
    const token = await new SignJWT({ name: claims.username })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(claims.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.ttlSeconds}s`)
      .sign(this.key);
    return { token, expiresIn: this.ttlSeconds };
  }

  async verify(token: string): Promise<AccessClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: AUDIENCE,
      });
      if (typeof payload.sub !== 'string' || typeof payload.name !== 'string') return null;
      return { userId: payload.sub, username: payload.name };
    } catch (error) {
      if (error instanceof errors.JOSEError) return null;
      throw error;
    }
  }
}
