import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config';

describe('configuration', () => {
  it('accepte un .env copié tel quel de .env.example : une variable vide vaut une absente', () => {
    const config = loadConfig({ NODE_ENV: 'development', JWT_SECRET: '', COOKIE_SECURE: '' });
    expect(config.jwtSecret.length).toBeGreaterThanOrEqual(32);
    expect(config.cookieSecure).toBe(false);
  });

  it('exige un JWT_SECRET d’au moins 32 caractères en production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: '' })).toThrow('obligatoire');
    expect(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'court' })).toThrow(
      '32 caractères',
    );
    const config = loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(48) });
    expect(config).toMatchObject({ cookieSecure: true, rankedSameIpAllowed: false });
  });
});
