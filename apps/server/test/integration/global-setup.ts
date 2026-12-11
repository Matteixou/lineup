import type { TestProject } from 'vitest/node';
import { startStack } from '../../scripts/stack';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
  }
}

/** Un PostgreSQL et un Redis pour toute la suite d'intégration, arrêtés à la fin. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const stack = await startStack();
  project.provide('databaseUrl', stack.databaseUrl);
  project.provide('redisUrl', stack.redisUrl);
  return () => stack.stop();
}
