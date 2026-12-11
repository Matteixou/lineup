import { describe, expect, it } from 'vitest';
import caddyfile from '../../../deploy/Caddyfile?raw';
import { CONTENT_SECURITY_POLICY } from '../vite.config';

/**
 * La CSP existe deux fois : en balise meta dans la page construite (vite.config.ts, que les tests
 * E2E vérifient) et en en-tête HTTP posé par Caddy en production (deploy/Caddyfile). L'en-tête
 * ajoute seulement frame-ancestors, qu'une balise meta ne peut pas porter.
 */
describe('CSP de production', () => {
  it('Caddy pose la même politique que la page construite, plus frame-ancestors', () => {
    const header = /header Content-Security-Policy "([^"]+)"/.exec(caddyfile)?.[1];
    expect(header).toBe(`${CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`);
  });
});
