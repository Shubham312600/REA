import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError } from '../../lib/firebase';
import {
  loadAiChatSessions,
  saveAiChatSessions,
  type AiChatSession,
} from './aiChatHistoryStore';
import {
  loadTeamRunHistory,
  saveTeamRunHistory,
  type TeamRunHistoryEntry,
} from './multiAgent/teamHistoryStore';
import {
  MAX_CLOUD_CHAT_SESSIONS,
  MAX_CLOUD_TEAM_RUNS,
  deserializeCloudChatSession,
  deserializeCloudTeamRun,
  isValidFirestoreDocId,
  mergeChatSessions,
  mergeTeamRuns,
  sanitizeChatSessionForCloud,
  sanitizeTeamRunForCloud,
} from './historyCloudSyncHelpers';

export const HISTORY_CLOUD_SYNC_META_KEY = 'apkinspector.history_cloud_sync_meta.v1';
const MAX_UPLOADS_PER_SYNC_PER_COLLECTION = 20;

export interface HistoryCloudSyncMeta {
  lastSyncedAtMs: number;
  lastUserId: string;
  chatCount: number;
  teamRunCount: number;
}

export interface HistoryCloudSyncResult {
  ok: boolean;
  chats: AiChatSession[];
  teamRuns: TeamRunHistoryEntry[];
  uploadedChats: number;
  downloadedChats: number;
  uploadedTeamRuns: number;
  downloadedTeamRuns: number;
  syncedAtMs: number | null;
  error: string | null;
}

export function canSyncWithCloud(user: User | null | undefined): user is User {
  return Boolean(
    user &&
      isValidFirestoreDocId(user.uid) &&
      user.emailVerified === true &&
      typeof user.email === 'string' &&
      user.email.trim().length >= 3 &&
      !user.isAnonymous,
  );
}

export function loadHistoryCloudSyncMeta(): HistoryCloudSyncMeta | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(HISTORY_CLOUD_SYNC_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HistoryCloudSyncMeta>;
    if (typeof parsed.lastSyncedAtMs !== 'number' || typeof parsed.lastUserId !== 'string') {
      return null;
    }
    return {
      lastSyncedAtMs: parsed.lastSyncedAtMs,
      lastUserId: parsed.lastUserId,
      chatCount: typeof parsed.chatCount === 'number' ? parsed.chatCount : 0,
      teamRunCount: typeof parsed.teamRunCount === 'number' ? parsed.teamRunCount : 0,
    };
  } catch {
    return null;
  }
}

function saveHistoryCloudSyncMeta(meta: HistoryCloudSyncMeta): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(HISTORY_CLOUD_SYNC_META_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage quota errors for sync metadata
  }
}

export function toSafeUserError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/permission-denied|Missing or insufficient permissions/i.test(raw)) {
    return 'Cloud sync blocked by Firestore security rules. Verify your email and try again.';
  }
  if (/offline|unavailable|network/i.test(raw)) {
    return 'Cannot reach cloud backup right now. Your local history is safe.';
  }
  if (/quota|resource-exhausted/i.test(raw)) {
    return 'Cloud backup quota reached temporarily. Try again later.';
  }
  return 'Cloud sync failed. Your local history was kept unchanged.';
}

export async function ensureUserProfileDoc(user: User): Promise<boolean> {
  if (!canSyncWithCloud(user) || !user.email) return false;
  const userRef = doc(db, 'users', user.uid);
  const path = `users/${user.uid}`;
  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) return true;
    const displayName = (user.displayName ?? user.email.split('@')[0] ?? 'REA User').slice(0, 120);
    await setDoc(userRef, {
      uid: user.uid,
      displayName,
      email: user.email,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function writeChatSessionDoc(user: User, session: AiChatSession): Promise<boolean> {
  const payload = sanitizeChatSessionForCloud(session, user.uid);
  if (!payload) return false;
  const ref = doc(db, 'users', user.uid, 'chatSessions', payload.sessionId);
  const path = `users/${user.uid}/chatSessions/${payload.sessionId}`;
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        title: payload.title,
        projectId: payload.projectId,
        projectName: payload.projectName,
        thinkingLevel: payload.thinkingLevel,
        messageCount: payload.messageCount,
        messages: payload.messages,
        clientUpdatedAtMs: payload.clientUpdatedAtMs,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function writeTeamRunDoc(user: User, entry: TeamRunHistoryEntry): Promise<boolean> {
  const payload = sanitizeTeamRunForCloud(entry, user.uid);
  if (!payload) return false;
  const ref = doc(db, 'users', user.uid, 'teamRuns', payload.runId);
  const path = `users/${user.uid}/teamRuns/${payload.runId}`;
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        userRequest: payload.userRequest,
        projectId: payload.projectId,
        projectName: payload.projectName,
        agentMode: payload.agentMode,
        status: payload.status,
        overallVerdict: payload.overallVerdict,
        overallLabel: payload.overallLabel,
        assignedAgentsCount: payload.assignedAgentsCount,
        succeededAgentsCount: payload.succeededAgentsCount,
        failedAgentsCount: payload.failedAgentsCount,
        totalTasks: payload.totalTasks,
        completedTasks: payload.completedTasks,
        failedTasks: payload.failedTasks,
        totalEvidenceCount: payload.totalEvidenceCount,
        formattedTotalActive: payload.formattedTotalActive,
        formattedTotalElapsed: payload.formattedTotalElapsed,
        finalSummary: payload.finalSummary,
        agents: payload.agents,
        reportMarkdown: payload.reportMarkdown,
        hasFullReport: payload.hasFullReport,
        clientUpdatedAt: payload.clientUpdatedAt,
        clientCompletedAt: payload.clientCompletedAt,
        clientUpdatedAtMs: payload.clientUpdatedAtMs,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function pushChatSessionToCloud(session: AiChatSession): Promise<boolean> {
  const user = auth.currentUser;
  if (!canSyncWithCloud(user)) return false;
  try {
    const ready = await ensureUserProfileDoc(user);
    if (!ready) return false;
    return await writeChatSessionDoc(user, session);
  } catch {
    return false;
  }
}

export async function deleteCloudChatSession(sessionId: string): Promise<boolean> {
  const user = auth.currentUser;
  if (!canSyncWithCloud(user) || !isValidFirestoreDocId(sessionId)) return false;
  try {
    await deleteDoc(doc(db, 'users', user.uid, 'chatSessions', sessionId));
    return true;
  } catch {
    return false;
  }
}

export async function pushTeamRunToCloud(entry: TeamRunHistoryEntry): Promise<boolean> {
  const user = auth.currentUser;
  if (!canSyncWithCloud(user)) return false;
  try {
    const ready = await ensureUserProfileDoc(user);
    if (!ready) return false;
    return await writeTeamRunDoc(user, entry);
  } catch {
    return false;
  }
}

export async function deleteCloudTeamRun(runId: string): Promise<boolean> {
  const user = auth.currentUser;
  if (!canSyncWithCloud(user) || !isValidFirestoreDocId(runId)) return false;
  try {
    await deleteDoc(doc(db, 'users', user.uid, 'teamRuns', runId));
    return true;
  } catch {
    return false;
  }
}

/**
 * Explicit on-demand cloud sync for both separate collections:
 * - /users/{uid}/chatSessions (AI Chats)
 * - /users/{uid}/teamRuns (Team AI Runs)
 * Uses one-time bounded getDocs queries with ownerId filter (zero listeners).
 */
export async function syncAllHistoryWithCloud(): Promise<HistoryCloudSyncResult> {
  const localChats = loadAiChatSessions();
  const localRuns = loadTeamRunHistory();
  const user = auth.currentUser;

  if (!canSyncWithCloud(user)) {
    return {
      ok: false,
      chats: localChats,
      teamRuns: localRuns,
      uploadedChats: 0,
      downloadedChats: 0,
      uploadedTeamRuns: 0,
      downloadedTeamRuns: 0,
      syncedAtMs: null,
      error: user
        ? 'Cloud backup requires a verified Google email account.'
        : 'Sign in with Google in Settings to sync history across devices.',
    };
  }

  try {
    await ensureUserProfileDoc(user);

    const chatsQuery = query(
      collection(db, 'users', user.uid, 'chatSessions'),
      where('ownerId', '==', user.uid),
      limit(MAX_CLOUD_CHAT_SESSIONS),
    );
    const runsQuery = query(
      collection(db, 'users', user.uid, 'teamRuns'),
      where('ownerId', '==', user.uid),
      limit(MAX_CLOUD_TEAM_RUNS),
    );

    const [chatSnap, runSnap] = await Promise.all([getDocs(chatsQuery), getDocs(runsQuery)]);

    const remoteChats: AiChatSession[] = [];
    for (const d of chatSnap.docs) {
      const parsed = deserializeCloudChatSession(d.data() as Record<string, unknown>);
      if (parsed) remoteChats.push(parsed);
    }

    const remoteRuns: TeamRunHistoryEntry[] = [];
    for (const d of runSnap.docs) {
      const parsed = deserializeCloudTeamRun(d.data() as Record<string, unknown>);
      if (parsed) remoteRuns.push(parsed);
    }

    const chatMerge = mergeChatSessions(localChats, remoteChats, MAX_CLOUD_CHAT_SESSIONS);
    const runMerge = mergeTeamRuns(localRuns, remoteRuns, MAX_CLOUD_TEAM_RUNS);

    saveAiChatSessions(chatMerge.merged);
    saveTeamRunHistory(runMerge.merged);

    let uploadedChats = 0;
    for (const chat of chatMerge.toUpload.slice(0, MAX_UPLOADS_PER_SYNC_PER_COLLECTION)) {
      if (await writeChatSessionDoc(user, chat)) uploadedChats += 1;
    }

    let uploadedTeamRuns = 0;
    for (const run of runMerge.toUpload.slice(0, MAX_UPLOADS_PER_SYNC_PER_COLLECTION)) {
      if (await writeTeamRunDoc(user, run)) uploadedTeamRuns += 1;
    }

    const syncedAtMs = Date.now();
    saveHistoryCloudSyncMeta({
      lastSyncedAtMs: syncedAtMs,
      lastUserId: user.uid,
      chatCount: chatMerge.merged.length,
      teamRunCount: runMerge.merged.length,
    });

    return {
      ok: true,
      chats: chatMerge.merged,
      teamRuns: runMerge.merged,
      uploadedChats,
      downloadedChats: chatMerge.downloadedCount,
      uploadedTeamRuns,
      downloadedTeamRuns: runMerge.downloadedCount,
      syncedAtMs,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      chats: localChats,
      teamRuns: localRuns,
      uploadedChats: 0,
      downloadedChats: 0,
      uploadedTeamRuns: 0,
      downloadedTeamRuns: 0,
      syncedAtMs: null,
      error: toSafeUserError(err),
    };
  }
}
