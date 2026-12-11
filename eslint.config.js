// @ts-check
import js from '@eslint/js';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import { importX } from 'eslint-plugin-import-x';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const DETERMINISM =
  'Le moteur doit rester déterministe : utiliser le PRNG à graine (src/rng.ts) et une horloge injectée par le serveur.';
const HEXAGONAL =
  "Le domaine du serveur ne dépend d'aucun adaptateur : passer par un port de src/domain/ports.ts.";
const MEMORY_ONLY =
  "Le jeton d'accès reste en mémoire (cahier des charges, section 8) : aucun stockage du navigateur.";
const NO_IO =
  'Le moteur ne fait aucune I/O : il doit tourner tel quel dans le navigateur et le serveur.';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/generated/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  importX.flatConfigs.recommended,
  importX.flatConfigs.typescript,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['playwright.config.ts'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      'import-x/resolver-next': [
        createTypeScriptImportResolver({
          project: ['packages/*/tsconfig.json', 'apps/*/tsconfig.json'],
          noWarnOnMultipleProjects: true,
        }),
      ],
    },
    rules: {
      // NF10 : aucune dépendance circulaire.
      'import-x/no-cycle': ['error', { ignoreExternal: true }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/consistent-type-imports': 'error',
      // Faux positifs avec les imports par défaut de fast-check et zod.
      'import-x/no-named-as-default-member': 'off',
    },
  },
  {
    // Règles anti-non-déterminisme et anti-I/O du moteur (cahier des charges, section 12).
    files: ['packages/engine/src/**/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: DETERMINISM },
        { object: 'Date', property: 'now', message: DETERMINISM },
        { object: 'performance', property: 'now', message: DETERMINISM },
      ],
      'no-restricted-globals': [
        'error',
        ...['Date', 'performance', 'setTimeout', 'setInterval', 'crypto'].map((name) => ({
          name,
          message: DETERMINISM,
        })),
        ...['fetch', 'process', 'window', 'document', 'localStorage'].map((name) => ({
          name,
          message: NO_IO,
        })),
      ],
      'no-restricted-imports': [
        'error',
        { patterns: [{ regex: '^node:|^(fs|path|os|net|http|https|crypto)$', message: NO_IO }] },
      ],
    },
  },
  {
    // Architecture hexagonale (cahier des charges, section 5) : le domaine du serveur ne voit ni
    // Fastify, ni Prisma, ni Redis, ni Socket.IO, ni l'horloge ou les minuteries du système.
    files: ['apps/server/src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex:
                '^(node:.*|fastify|@fastify/.*|socket\\.io.*|ioredis|@prisma/.*|pino|jose|@node-rs/.*)$|/adapters/|/generated/',
              message: HEXAGONAL,
            },
          ],
        },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: HEXAGONAL },
        { object: 'Date', property: 'now', message: HEXAGONAL },
      ],
      'no-restricted-globals': [
        'error',
        ...['setTimeout', 'setInterval', 'process', 'crypto', 'fetch'].map((name) => ({
          name,
          message: HEXAGONAL,
        })),
      ],
    },
  },
  {
    // Scénarios k6 (load/) : exécutés par k6, qui fournit __ENV et ses modules k6/*.
    files: ['load/**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: { __ENV: 'readonly', __VU: 'readonly', __ITER: 'readonly', console: 'readonly' },
      parserOptions: { projectService: false, project: null },
    },
    rules: { 'import-x/no-unresolved': ['error', { ignore: ['^k6(/|$)'] }] },
  },
  {
    // Scripts Node de génération (icônes) : hors des projets TypeScript, sans vérification de types.
    files: ['**/scripts/**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: globals.node,
      parserOptions: { projectService: false, project: null },
    },
  },
  {
    // Front : règles des hooks React (compilateur React inclus) et session en mémoire seulement.
    files: ['apps/web/src/**/*.{ts,tsx}', 'apps/web/test/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat['recommended-latest']],
    languageOptions: { globals: globals.browser },
    rules: {
      'react-hooks/exhaustive-deps': 'error',
      'no-restricted-globals': [
        'error',
        ...['localStorage', 'sessionStorage', 'indexedDB'].map((name) => ({
          name,
          message: MEMORY_ONLY,
        })),
      ],
      'no-restricted-properties': [
        'error',
        ...['localStorage', 'sessionStorage', 'indexedDB'].map((property) => ({
          object: 'window',
          property,
          message: MEMORY_ONLY,
        })),
        { object: 'document', property: 'cookie', message: MEMORY_ONLY },
      ],
    },
  },
  {
    files: ['**/test/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    files: ['**/*.js', '**/vitest.config.ts'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },
);
