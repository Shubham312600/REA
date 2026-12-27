export * from './types.ts';
export * from './redact.ts';
export * from './memoryStore.ts';
export * from './postgresStore.ts';

import { isSqlConfigured } from '../../../src/db/index.ts';
import { InMemoryMultiAgentStore } from './memoryStore.ts';
import { PostgresMultiAgentStore } from './postgresStore.ts';
import type { MultiAgentStore } from './types.ts';

export function createMultiAgentStore(env: NodeJS.ProcessEnv = process.env): MultiAgentStore {
  if (isSqlConfigured(env)) {
    return new PostgresMultiAgentStore();
  }
  return new InMemoryMultiAgentStore();
}
