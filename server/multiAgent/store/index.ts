export * from './types.ts';
export * from './redact.ts';
export * from './memoryStore.ts';

import { InMemoryMultiAgentStore } from './memoryStore.ts';
import type { MultiAgentStore } from './types.ts';

export function createMultiAgentStore(): MultiAgentStore {
  return new InMemoryMultiAgentStore();
}
