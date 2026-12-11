/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * En développement, Vite sert le front et relaie l'API et le WebSocket vers le serveur de jeu :
 * tout est sur la même origine, comme en production derrière Caddy. Le cookie de
 * rafraîchissement (SameSite=Strict, Path=/api/v1/auth) fonctionne donc sans CORS.
 */
const target = process.env.LINEUP_SERVER_URL ?? 'http://localhost:4000';
const proxy = {
  '/api': { target, changeOrigin: false },
  '/socket.io': { target, ws: true, changeOrigin: false },
};

/**
 * CSP de la page construite (cahier des charges, section 8) : ni script ni style en ligne, ni
 * `unsafe-eval`. Posée en balise meta pour que `vite preview` et les tests E2E tournent sous la
 * même politique que la production ; le serveur web la doublera d'un en-tête (frame-ancestors).
 * Absente en développement, où Vite injecte ses styles et son client de rechargement.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  return {
    name: 'lineup-csp',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
        injectTo: 'head-prepend',
      },
    ],
  };
}

export default defineConfig({
  plugins: [react(), contentSecurityPolicy()],
  server: { port: 5173, strictPort: true, proxy },
  preview: { port: 4173, strictPort: true, proxy },
  build: {
    target: 'es2022',
    // Pas de script ni de style en ligne : le front doit tenir sous une CSP stricte.
    assetsInlineLimit: 0,
    reportCompressedSize: true,
  },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.spec.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
    coverage: { provider: 'v8', include: ['src/**'], exclude: ['src/main.tsx'] },
  },
});
