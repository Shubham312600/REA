export * from './types.ts';
export * from './redact.ts';
export * from './memoryStore.ts';
export * from './postgresStore.ts';

import { isSqlConfigured } from '../../../src/db/index.ts';
import { getMissingSqlEnvVars, isDurableStoreRequired } from '../../../src/db/migrations.ts';
import { InMemoryMultiAgentStore } from './memoryStore.ts';
import { PostgresMultiAgentStore } from './postgresStore.ts';
import type { MultiAgentStore } from './types.ts';

export function createMultiAgentStore(env: NodeJS.ProcessEnv = process.env): MultiAgentStore {
  if (isSqlConfigured(env)) {
    return new PostgresMultiAgentStore();
  }
  if (isDurableStoreRequired(env)) {
    const missing = getMissingSqlEnvVars(env);
    throw new Error(
      `Refusing silent fallback to in-memory store: durable PostgreSQL storage is required in this environment. Missing: ${missing.join(', ')}. Configure SQL_* variables or explicitly set REA_ALLOW_MEMORY_STORE=true only for ephemeral testing.`,
    );
  }
  return new InMemoryMultiAgentStore();
}

