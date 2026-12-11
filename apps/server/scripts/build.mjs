/**
 * Build de production du serveur : un seul fichier ESM (`dist/main.mjs`) qui embarque le moteur,
 * le protocole, le client Prisma généré et les dépendances JavaScript. Restent externes les modules
 * natifs ou optionnels, installés à part dans l'image Docker (voir apps/server/Dockerfile).
 */
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

/** Modules natifs (binaire par plateforme) ou optionnels jamais chargés en production. */
export const EXTERNAL = ['@node-rs/argon2', 'pg-native', 'bufferutil', 'utf-8-validate'];

const result = await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  legalComments: 'linked',
  metafile: true,
  external: EXTERNAL,
  // Les dépendances CommonJS (fastify, socket.io, pg…) appellent require() : on le fournit à l'ESM.
  banner: {
    js: "import { createRequire as __lineupRequire } from 'node:module'; const require = __lineupRequire(import.meta.url);",
  },
  logLevel: 'warning',
});

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const bytes = Object.values(result.metafile.outputs).reduce((sum, output) => sum + output.bytes, 0);
console.log(`dist/main.mjs : ${(bytes / 1024 / 1024).toFixed(1)} Mo (serveur ${pkg.version})`);
