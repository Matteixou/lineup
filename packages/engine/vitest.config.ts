import { configDefaults, defineConfig } from 'vitest/config';

/** Nombre de parties aléatoires par mode ; ENGINE_PROPERTY_RUNS, s'il est défini, l'emporte. */
const PROPERTY_RUNS: Record<string, string> = { test: '10000', coverage: '1000', quick: '400' };

export default defineConfig(({ mode }) => ({
  test: {
    include: ['test/**/*.spec.ts'],
    // Sous l'instrumentation de couverture, un chronométrage ne mesure rien : le benchmark NF01
    // (perf.spec.ts) ne tourne qu'avec `pnpm test`, que la CI lance aussi, sans couverture.
    exclude: [...configDefaults.exclude, ...(mode === 'coverage' ? ['test/perf.spec.ts'] : [])],
    env: {
      ENGINE_PROPERTY_RUNS: process.env.ENGINE_PROPERTY_RUNS ?? PROPERTY_RUNS[mode] ?? '10000',
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/index.ts', 'src/types.ts'],
      reporter: ['text', 'json-summary', 'html'],
      thresholds: { lines: 90, functions: 90, branches: 90, statements: 90 },
    },
  },
}));
