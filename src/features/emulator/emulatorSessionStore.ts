import type {
  EmulatorHostProfile,
  EmulatorSessionRecord,
  EmulatorSessionState,
} from './emulatorContracts';
import { transitionEmulatorState } from './emulatorContracts';

/**
 * Ephemeral in-memory store for the active self-hosted emulator host connection
 * and auth token. By security policy, auth tokens NEVER touch localStorage,
 * sessionStorage, or IndexedDB and are cleared immediately on disconnect.
 */
export interface EmulatorStoreSnapshot {
  host: EmulatorHostProfile | null;
  hasAuthToken: boolean;
  session: EmulatorSessionRecord | null;
}

type Listener = (snapshot: EmulatorStoreSnapshot) => void;

class EmulatorSessionStore {
  private host: EmulatorHostProfile | null = null;
  private authToken: string | null = null;
  private session: EmulatorSessionRecord | null = null;
  private listeners = new Set<Listener>();

  private snapshot: EmulatorStoreSnapshot = Object.freeze({
    host: null,
    hasAuthToken: false,
    session: null,
  });

  private rebuildSnapshot(): void {
    const frozenHost: EmulatorHostProfile | null = this.host
      ? Object.freeze({
          ...this.host,
          capabilities: Object.freeze({
            ...this.host.capabilities,
            supportedAbis: Object.freeze([...this.host.capabilities.supportedAbis]) as unknown as string[],
          }),
        })
      : null;
    const frozenSession: EmulatorSessionRecord | null = this.session
      ? Object.freeze({ ...this.session })
      : null;
    this.snapshot = Object.freeze({
      host: frozenHost,
      hasAuthToken: Boolean(this.authToken),
      session: frozenSession,
    });
  }

  private emit(): void {
    this.rebuildSnapshot();
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  /** Returns a referentially stable snapshot safe for React useSyncExternalStore. */
  getSnapshot(): EmulatorStoreSnapshot {
    return this.snapshot;
  }

  /** Returns the in-memory Bearer token for authorized gateway calls only. */
  getAuthToken(): string | null {
    return this.authToken;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setConnectedHost(host: EmulatorHostProfile, authToken: string | null): void {
    const cleanToken = authToken ? authToken.trim() : null;
    this.host = {
      ...host,
      capabilities: {
        ...host.capabilities,
        supportedAbis: [...host.capabilities.supportedAbis],
      },
    };
    this.authToken = cleanToken && cleanToken.length > 0 ? cleanToken : null;
    this.emit();
  }

  setSession(session: EmulatorSessionRecord | null): void {
    this.session = session ? { ...session } : null;
    this.emit();
  }

  updateSessionState(
    nextState: EmulatorSessionState,
    patch: Partial<Omit<EmulatorSessionRecord, 'state' | 'sessionId' | 'hostId'>> = {},
  ): EmulatorSessionRecord | null {
    if (!this.session) return null;
    const validatedState =
      this.session.state === nextState
        ? nextState
        : transitionEmulatorState(this.session.state, nextState);
    this.session = {
      ...this.session,
      ...patch,
      state: validatedState,
      updatedAtEpochMs: patch.updatedAtEpochMs ?? Date.now(),
    };
    this.emit();
    return { ...this.session };
  }

  disconnect(): void {
    this.host = null;
    this.authToken = null;
    this.session = null;
    this.emit();
  }
}

export const emulatorSessionStore = new EmulatorSessionStore();

/** Utility helper for creating a fresh non-secret snapshot copy for capability derivation. */
export function createEmulatorStoreForTesting(): EmulatorSessionStore {
  return new EmulatorSessionStore();
}
