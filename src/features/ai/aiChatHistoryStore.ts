import { redactPotentialSecrets, type ReaAiThinkingLevel } from './reaAgentTools';
import type { AiChatMessage } from './reaAgentClient';
import {
  groupStepsIntoAtomicUnits,
  sanitizeReplayStepsForThoughtSignatures,
} from './reaAgentMemory';

export const AI_CHAT_SESSIONS_STORAGE_KEY = 'apkinspector.ai_sessions.v1';
export const AI_CHAT_ACTIVE_ID_STORAGE_KEY = 'apkinspector.ai_active_session.v1';
export const LEGACY_AI_CHAT_STORAGE_KEY = 'apkinspector.ai_chat.v1';

export const MAX_SAVED_AI_SESSIONS = 40;
export const MAX_MESSAGES_PER_SESSION = 60;
export const MAX_PRIOR_STEPS_PER_SESSION = 40;
const MAX_PRIOR_STEPS_JSON_BYTES = 180_000;

export interface AiChatSession {
  id: string;
  title: string;
  projectId: string | null;
  projectName: string | null;
  thinkingLevel: ReaAiThinkingLevel;
  messages: AiChatMessage[];
  priorSteps: unknown[];
  createdAtEpochMs: number;
  updatedAtEpochMs: number;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getStorage(override?: StorageLike): StorageLike | null {
  if (override) return override;
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    return null;
  }
  return null;
}

export function createAiSessionId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `chat_${Date.now().toString(36)}_${rand}`;
}

export function deriveSessionTitle(firstPrompt: string): string {
  const cleaned = redactPotentialSecrets(firstPrompt)
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'New AI Chat';
  return cleaned.length > 56 ? `${cleaned.slice(0, 56).trim()}…` : cleaned;
}

const SIGNATURE_FIELD_KEYS = new Set(['signature', 'thought_signature', 'thoughtSignature']);

function sanitizeStepValue(
  value: unknown,
  depth = 0,
  keyName?: string,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (depth > 6) return '[nested]';
  if (typeof value === 'string') {
    // Cryptographic thought signatures must stay byte-for-byte intact for Gemini replay.
    if (keyName && SIGNATURE_FIELD_KEYS.has(keyName)) {
      return value;
    }
    const safe = redactPotentialSecrets(value);
    return safe.length > 6000 ? `${safe.slice(0, 6000)}… [truncated]` : safe;
  }
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    return value.slice(0, 40).map((item) => sanitizeStepValue(item, depth + 1, undefined, seen));
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (seen.has(obj)) return '[circular]';
    seen.add(obj);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj).slice(0, 40)) {
      out[k] = sanitizeStepValue(v, depth + 1, k, seen);
    }
    return out;
  }
  return value;
}

function trimPriorSteps(steps: unknown[]): unknown[] {
  if (!Array.isArray(steps) || steps.length === 0) return [];
  const safe = steps.map((s) => sanitizeStepValue(s));
  let units = groupStepsIntoAtomicUnits(safe);
  let trimmed = units.flat();
  while (
    (trimmed.length > MAX_PRIOR_STEPS_PER_SESSION ||
      (() => {
        try {
          return JSON.stringify(trimmed).length > MAX_PRIOR_STEPS_JSON_BYTES;
        } catch {
          return true;
        }
      })()) &&
    units.length > 1
  ) {
    units = units.slice(1);
    trimmed = units.flat();
  }
  return sanitizeReplayStepsForThoughtSignatures(trimmed);
}

export function compactSessionForStorage(session: AiChatSession): AiChatSession {
  const rawMessages = Array.isArray(session.messages) ? session.messages : [];
  const safeMessages = rawMessages.slice(-MAX_MESSAGES_PER_SESSION).map((m) => ({
    ...m,
    text: redactPotentialSecrets(typeof m.text === 'string' ? m.text : String(m.text ?? '')),
    errorBanner: m.errorBanner ? redactPotentialSecrets(String(m.errorBanner)) : undefined,
    thoughts: Array.isArray(m.thoughts)
      ? m.thoughts.map((t) => redactPotentialSecrets(typeof t === 'string' ? t : String(t ?? '')))
      : undefined,
    remainingChunks: Array.isArray(m.remainingChunks)
      ? m.remainingChunks.map((c) => redactPotentialSecrets(typeof c === 'string' ? c : String(c ?? '')))
      : undefined,
    toolCalls: Array.isArray(m.toolCalls)
      ? m.toolCalls.map((t) => ({
          ...t,
          arguments:
            t.arguments && typeof t.arguments === 'object' && !Array.isArray(t.arguments)
              ? t.arguments
              : {},
          summary: t.summary ? redactPotentialSecrets(String(t.summary)) : undefined,
          // Drop raw tool JSON payloads so localStorage stays fast and compact
          result: undefined,
        }))
      : undefined,
  }));

  return {
    id: session.id,
    title: deriveSessionTitle(session.title),
    projectId: session.projectId ?? null,
    projectName: session.projectName ?? null,
    thinkingLevel: session.thinkingLevel ?? 'medium',
    messages: safeMessages,
    priorSteps: trimPriorSteps(session.priorSteps),
    createdAtEpochMs: session.createdAtEpochMs || Date.now(),
    updatedAtEpochMs: session.updatedAtEpochMs || Date.now(),
  };
}

function isValidSession(value: unknown): value is AiChatSession {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<AiChatSession>;
  return typeof s.id === 'string' && s.id.length > 0 && Array.isArray(s.messages);
}

function migrateLegacySingleChat(storage: StorageLike): AiChatSession[] {
  try {
    const raw = storage.getItem(LEGACY_AI_CHAT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AiChatMessage[];
    if (!Array.isArray(parsed) || parsed.length === 0) return [];
    const firstUser = parsed.find((m) => m.role === 'user');
    const now = Date.now();
    const migrated = compactSessionForStorage({
      id: createAiSessionId(),
      title: deriveSessionTitle(firstUser?.text ?? 'Saved AI Chat'),
      projectId: null,
      projectName: null,
      thinkingLevel: 'medium',
      messages: parsed,
      priorSteps: [],
      createdAtEpochMs: parsed[0]?.timestampEpochMs ?? now,
      updatedAtEpochMs: parsed[parsed.length - 1]?.timestampEpochMs ?? now,
    });
    storage.setItem(AI_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify([migrated]));
    storage.setItem(AI_CHAT_ACTIVE_ID_STORAGE_KEY, migrated.id);
    storage.removeItem(LEGACY_AI_CHAT_STORAGE_KEY);
    return [migrated];
  } catch {
    return [];
  }
}

export function loadAiChatSessions(storageOverride?: StorageLike): AiChatSession[] {
  const storage = getStorage(storageOverride);
  if (!storage) return [];
  try {
    const raw = storage.getItem(AI_CHAT_SESSIONS_STORAGE_KEY);
    if (!raw) {
      return migrateLegacySingleChat(storage);
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidSession)
      .sort((a, b) => (b.updatedAtEpochMs ?? 0) - (a.updatedAtEpochMs ?? 0))
      .slice(0, MAX_SAVED_AI_SESSIONS);
  } catch {
    return [];
  }
}

export function saveAiChatSessions(
  sessions: AiChatSession[],
  storageOverride?: StorageLike,
): boolean {
  const storage = getStorage(storageOverride);
  if (!storage) return false;
  const sorted = [...sessions]
    .sort((a, b) => (b.updatedAtEpochMs ?? 0) - (a.updatedAtEpochMs ?? 0))
    .slice(0, MAX_SAVED_AI_SESSIONS)
    .map(compactSessionForStorage);

  // First try full save; if quota is exceeded, drop oldest replay steps then oldest chats
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const payload =
        attempt === 0
          ? sorted
          : attempt === 1
            ? sorted.map((s, idx) => (idx < 5 ? s : { ...s, priorSteps: [] }))
            : sorted.slice(0, 15).map((s) => ({ ...s, priorSteps: [] }));
      storage.setItem(AI_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch {
      // Retry with smaller payload
    }
  }
  return false;
}

export function upsertAiChatSession(
  session: AiChatSession,
  storageOverride?: StorageLike,
): AiChatSession[] {
  const existing = loadAiChatSessions(storageOverride);
  const compacted = compactSessionForStorage(session);
  const next = [compacted, ...existing.filter((s) => s.id !== compacted.id)]
    .sort((a, b) => b.updatedAtEpochMs - a.updatedAtEpochMs)
    .slice(0, MAX_SAVED_AI_SESSIONS);
  saveAiChatSessions(next, storageOverride);
  return next;
}

export function renameAiChatSession(
  sessionId: string,
  newTitle: string,
  storageOverride?: StorageLike,
): AiChatSession[] {
  const cleaned = deriveSessionTitle(newTitle);
  const existing = loadAiChatSessions(storageOverride);
  const next = existing.map((s) =>
    s.id === sessionId ? { ...s, title: cleaned } : s,
  );
  saveAiChatSessions(next, storageOverride);
  return next;
}

export function deleteAiChatSession(
  sessionId: string,
  storageOverride?: StorageLike,
): AiChatSession[] {
  const storage = getStorage(storageOverride);
  const existing = loadAiChatSessions(storageOverride);
  const next = existing.filter((s) => s.id !== sessionId);
  saveAiChatSessions(next, storageOverride);
  if (storage && getActiveAiSessionId(storage) === sessionId) {
    setActiveAiSessionId(null, storage);
  }
  return next;
}

export function clearAllAiChatSessions(storageOverride?: StorageLike): void {
  const storage = getStorage(storageOverride);
  if (!storage) return;
  try {
    storage.removeItem(AI_CHAT_SESSIONS_STORAGE_KEY);
    storage.removeItem(AI_CHAT_ACTIVE_ID_STORAGE_KEY);
    storage.removeItem(LEGACY_AI_CHAT_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export function getActiveAiSessionId(storageOverride?: StorageLike): string | null {
  const storage = getStorage(storageOverride);
  if (!storage) return null;
  try {
    const val = storage.getItem(AI_CHAT_ACTIVE_ID_STORAGE_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export function setActiveAiSessionId(
  sessionId: string | null,
  storageOverride?: StorageLike,
): void {
  const storage = getStorage(storageOverride);
  if (!storage) return;
  try {
    if (sessionId) storage.setItem(AI_CHAT_ACTIVE_ID_STORAGE_KEY, sessionId);
    else storage.removeItem(AI_CHAT_ACTIVE_ID_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function filterAiChatSessions(
  sessions: AiChatSession[],
  query: string,
  projectId?: string | null,
): AiChatSession[] {
  const q = query.trim().toLowerCase();
  return sessions.filter((s) => {
    if (projectId && s.projectId !== projectId) return false;
    if (!q) return true;
    if (s.title.toLowerCase().includes(q)) return true;
    if ((s.projectName ?? '').toLowerCase().includes(q)) return true;
    return s.messages.some((m) => m.text.toLowerCase().includes(q));
  });
}

export function countSessionToolCalls(session: AiChatSession): number {
  return session.messages.reduce((sum, m) => sum + (m.toolCalls?.length ?? 0), 0);
}
