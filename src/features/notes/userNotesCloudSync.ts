import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError } from '../../lib/firebase';
import { canSyncWithCloud, ensureUserProfileDoc, toSafeUserError } from '../ai/historyCloudSync';

export const USER_NOTES_STORAGE_KEY = 'apkinspector.user_notes.v1';
export const MAX_USER_NOTES_QUERY = 50;
export const NOTE_TITLE_MAX_LEN = 140;
export const NOTE_BODY_MAX_LEN = 8000;
export const NOTE_TAGS_MAX_COUNT = 10;
export const NOTE_TAG_MAX_LEN = 40;

const NOTE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const PROJECT_KEY_RE = /^[a-zA-Z0-9_.-]{1,128}$/;

export interface UserNoteRecord {
  noteId: string;
  projectKey: string;
  title: string;
  body: string;
  tags: string[];
  clientCreatedAtMs: number;
  clientUpdatedAtMs: number;
  syncedToCloud: boolean;
}

export interface UserNoteInput {
  projectKey: string;
  title: string;
  body: string;
  tags?: string[] | string;
}

export interface UserNoteCreatePayload {
  ownerId: string;
  projectKey: string;
  title: string;
  body: string;
  tags: string[];
}

export interface UserNoteUpdatePayload {
  title: string;
  body: string;
  tags: string[];
}

export interface UserNoteMutationResult {
  ok: boolean;
  note: UserNoteRecord | null;
  synced: boolean;
  error: string | null;
}

export interface UserNoteDeleteResult {
  ok: boolean;
  synced: boolean;
  error: string | null;
}

export interface UserNotesSyncResult {
  ok: boolean;
  notes: UserNoteRecord[];
  uploadedCount: number;
  downloadedCount: number;
  syncedAtMs: number | null;
  error: string | null;
}

export function isValidNoteId(raw: string): boolean {
  return NOTE_ID_RE.test(raw);
}

export function normalizeProjectKey(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128);
  if (!cleaned || !PROJECT_KEY_RE.test(cleaned)) {
    return 'workspace_default';
  }
  return cleaned;
}

export function normalizeNoteTags(raw: string[] | string | undefined): string[] {
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,\n]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().slice(0, NOTE_TAG_MAX_LEN);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= NOTE_TAGS_MAX_COUNT) break;
  }
  return out;
}

export function generateNoteId(): string {
  const ts = Date.now().toString(36);
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  return `note_${ts}_${rand}`.slice(0, 128);
}

/**
 * Validates and shapes a new note payload matching firestore.rules `isValidUserNote`
 * verbatim (excluding server-assigned `createdAt` / `updatedAt` timestamps).
 */
export function buildUserNoteCreatePayload(
  input: UserNoteInput,
  ownerId: string,
): { ok: true; payload: UserNoteCreatePayload } | { ok: false; error: string } {
  if (!NOTE_ID_RE.test(ownerId)) {
    return { ok: false, error: 'Invalid owner identity for cloud note.' };
  }
  const title = input.title.trim().slice(0, NOTE_TITLE_MAX_LEN);
  if (!title) {
    return { ok: false, error: 'Note title is required (1–140 characters).' };
  }
  const body = input.body.slice(0, NOTE_BODY_MAX_LEN);
  const projectKey = normalizeProjectKey(input.projectKey);
  if (!PROJECT_KEY_RE.test(projectKey)) {
    return { ok: false, error: 'Invalid project key for note.' };
  }
  const tags = normalizeNoteTags(input.tags);
  return {
    ok: true,
    payload: {
      ownerId,
      projectKey,
      title,
      body,
      tags,
    },
  };
}

/**
 * Validates and shapes an update payload matching firestore.rules `affectedKeys().hasOnly(['title', 'body', 'tags', 'updatedAt'])`.
 */
export function buildUserNoteUpdatePayload(
  input: Pick<UserNoteInput, 'title' | 'body' | 'tags'>,
): { ok: true; payload: UserNoteUpdatePayload } | { ok: false; error: string } {
  const title = input.title.trim().slice(0, NOTE_TITLE_MAX_LEN);
  if (!title) {
    return { ok: false, error: 'Note title is required (1–140 characters).' };
  }
  const body = input.body.slice(0, NOTE_BODY_MAX_LEN);
  const tags = normalizeNoteTags(input.tags);
  return {
    ok: true,
    payload: {
      title,
      body,
      tags,
    },
  };
}

export function loadLocalUserNotes(projectKey?: string): UserNoteRecord[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(USER_NOTES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const normalizedFilter = projectKey ? normalizeProjectKey(projectKey) : null;
    const valid: UserNoteRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Partial<UserNoteRecord>;
      if (typeof r.noteId !== 'string' || !isValidNoteId(r.noteId)) continue;
      if (typeof r.projectKey !== 'string' || !PROJECT_KEY_RE.test(r.projectKey)) continue;
      if (typeof r.title !== 'string' || !r.title.trim()) continue;
      const record: UserNoteRecord = {
        noteId: r.noteId,
        projectKey: r.projectKey,
        title: r.title.slice(0, NOTE_TITLE_MAX_LEN),
        body: typeof r.body === 'string' ? r.body.slice(0, NOTE_BODY_MAX_LEN) : '',
        tags: normalizeNoteTags(Array.isArray(r.tags) ? r.tags : []),
        clientCreatedAtMs: typeof r.clientCreatedAtMs === 'number' ? r.clientCreatedAtMs : Date.now(),
        clientUpdatedAtMs: typeof r.clientUpdatedAtMs === 'number' ? r.clientUpdatedAtMs : Date.now(),
        syncedToCloud: r.syncedToCloud === true,
      };
      if (!normalizedFilter || record.projectKey === normalizedFilter) {
        valid.push(record);
      }
    }
    return valid.sort((a, b) => b.clientUpdatedAtMs - a.clientUpdatedAtMs);
  } catch {
    return [];
  }
}

export function saveLocalUserNotes(notes: UserNoteRecord[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const bounded = [...notes]
      .sort((a, b) => b.clientUpdatedAtMs - a.clientUpdatedAtMs)
      .slice(0, 200);
    localStorage.setItem(USER_NOTES_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function toEpochMs(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis: unknown }).toMillis === 'function') {
    return Number((value as { toMillis: () => number }).toMillis()) || fallback;
  }
  return fallback;
}

export function deserializeCloudUserNote(
  noteId: string,
  data: Record<string, unknown>,
): UserNoteRecord | null {
  if (!isValidNoteId(noteId)) return null;
  const projectKey = typeof data.projectKey === 'string' ? data.projectKey : '';
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  if (!PROJECT_KEY_RE.test(projectKey) || !title) return null;
  const body = typeof data.body === 'string' ? data.body.slice(0, NOTE_BODY_MAX_LEN) : '';
  const tags = normalizeNoteTags(Array.isArray(data.tags) ? (data.tags as string[]) : []);
  const now = Date.now();
  const createdAtMs = toEpochMs(data.createdAt, now);
  const updatedAtMs = toEpochMs(data.updatedAt, createdAtMs);
  return {
    noteId,
    projectKey,
    title: title.slice(0, NOTE_TITLE_MAX_LEN),
    body,
    tags,
    clientCreatedAtMs: createdAtMs,
    clientUpdatedAtMs: updatedAtMs,
    syncedToCloud: true,
  };
}

export function mergeUserNotes(
  localNotes: UserNoteRecord[],
  remoteNotes: UserNoteRecord[],
): { merged: UserNoteRecord[]; toUpload: UserNoteRecord[]; downloadedCount: number } {
  const byId = new Map<string, UserNoteRecord>();
  const toUpload: UserNoteRecord[] = [];
  let downloadedCount = 0;

  for (const r of remoteNotes) {
    byId.set(r.noteId, { ...r, syncedToCloud: true });
  }

  for (const l of localNotes) {
    const existing = byId.get(l.noteId);
    if (!existing) {
      byId.set(l.noteId, l);
      if (!l.syncedToCloud) toUpload.push(l);
      continue;
    }
    if (l.clientUpdatedAtMs > existing.clientUpdatedAtMs && !l.syncedToCloud) {
      byId.set(l.noteId, l);
      toUpload.push(l);
    }
  }

  const localIds = new Set(localNotes.map((n) => n.noteId));
  for (const r of remoteNotes) {
    if (!localIds.has(r.noteId)) downloadedCount += 1;
  }

  const merged = Array.from(byId.values()).sort((a, b) => b.clientUpdatedAtMs - a.clientUpdatedAtMs);
  return { merged, toUpload, downloadedCount };
}

function upsertLocalNote(record: UserNoteRecord): void {
  const all = loadLocalUserNotes();
  const next = [record, ...all.filter((n) => n.noteId !== record.noteId)];
  saveLocalUserNotes(next);
}

function removeLocalNote(noteId: string): void {
  const all = loadLocalUserNotes();
  saveLocalUserNotes(all.filter((n) => n.noteId !== noteId));
}

export async function createUserNote(input: UserNoteInput): Promise<UserNoteMutationResult> {
  const user = auth.currentUser;
  const noteId = generateNoteId();
  const now = Date.now();
  const validation = buildUserNoteCreatePayload(input, user?.uid ?? 'local_offline');
  if (!validation.ok) {
    return { ok: false, note: null, synced: false, error: validation.error };
  }

  const localRecord: UserNoteRecord = {
    noteId,
    projectKey: validation.payload.projectKey,
    title: validation.payload.title,
    body: validation.payload.body,
    tags: validation.payload.tags,
    clientCreatedAtMs: now,
    clientUpdatedAtMs: now,
    syncedToCloud: false,
  };
  upsertLocalNote(localRecord);

  if (!canSyncWithCloud(user)) {
    return { ok: true, note: localRecord, synced: false, error: null };
  }

  const cloudCheck = buildUserNoteCreatePayload(input, user.uid);
  if (!cloudCheck.ok) {
    return { ok: true, note: localRecord, synced: false, error: cloudCheck.error };
  }

  const path = `users/${user.uid}/notes/${noteId}`;
  try {
    const profileReady = await ensureUserProfileDoc(user);
    if (!profileReady) {
      return { ok: true, note: localRecord, synced: false, error: 'Saved locally. Sign in with a verified email to sync.' };
    }
    await setDoc(doc(db, 'users', user.uid, 'notes', noteId), {
      ...cloudCheck.payload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const syncedRecord: UserNoteRecord = { ...localRecord, syncedToCloud: true };
    upsertLocalNote(syncedRecord);
    return { ok: true, note: syncedRecord, synced: true, error: null };
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.CREATE, path);
    } catch (wrapped) {
      return { ok: true, note: localRecord, synced: false, error: toSafeUserError(wrapped) };
    }
  }
}

export async function updateUserNote(
  noteId: string,
  input: Pick<UserNoteInput, 'title' | 'body' | 'tags'>,
): Promise<UserNoteMutationResult> {
  if (!isValidNoteId(noteId)) {
    return { ok: false, note: null, synced: false, error: 'Invalid note ID.' };
  }
  const validation = buildUserNoteUpdatePayload(input);
  if (!validation.ok) {
    return { ok: false, note: null, synced: false, error: validation.error };
  }
  const existing = loadLocalUserNotes().find((n) => n.noteId === noteId);
  if (!existing) {
    return { ok: false, note: null, synced: false, error: 'Note not found.' };
  }
  const updatedLocal: UserNoteRecord = {
    ...existing,
    title: validation.payload.title,
    body: validation.payload.body,
    tags: validation.payload.tags,
    clientUpdatedAtMs: Date.now(),
    syncedToCloud: false,
  };
  upsertLocalNote(updatedLocal);

  const user = auth.currentUser;
  if (!canSyncWithCloud(user)) {
    return { ok: true, note: updatedLocal, synced: false, error: null };
  }

  const path = `users/${user.uid}/notes/${noteId}`;
  try {
    await updateDoc(doc(db, 'users', user.uid, 'notes', noteId), {
      title: validation.payload.title,
      body: validation.payload.body,
      tags: validation.payload.tags,
      updatedAt: serverTimestamp(),
    });
    const syncedRecord: UserNoteRecord = { ...updatedLocal, syncedToCloud: true };
    upsertLocalNote(syncedRecord);
    return { ok: true, note: syncedRecord, synced: true, error: null };
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.UPDATE, path);
    } catch (wrapped) {
      return { ok: true, note: updatedLocal, synced: false, error: toSafeUserError(wrapped) };
    }
  }
}

export async function deleteUserNote(noteId: string): Promise<UserNoteDeleteResult> {
  if (!isValidNoteId(noteId)) {
    return { ok: false, synced: false, error: 'Invalid note ID.' };
  }
  removeLocalNote(noteId);

  const user = auth.currentUser;
  if (!canSyncWithCloud(user)) {
    return { ok: true, synced: false, error: null };
  }

  const path = `users/${user.uid}/notes/${noteId}`;
  try {
    await deleteDoc(doc(db, 'users', user.uid, 'notes', noteId));
    return { ok: true, synced: true, error: null };
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.DELETE, path);
    } catch (wrapped) {
      return { ok: true, synced: false, error: toSafeUserError(wrapped) };
    }
  }
}

export async function syncUserNotesWithCloud(projectKey?: string): Promise<UserNotesSyncResult> {
  const normalizedFilter = projectKey ? normalizeProjectKey(projectKey) : undefined;
  const localAll = loadLocalUserNotes();
  const localScoped = normalizedFilter
    ? localAll.filter((n) => n.projectKey === normalizedFilter)
    : localAll;
  const user = auth.currentUser;

  if (!canSyncWithCloud(user)) {
    return {
      ok: false,
      notes: localScoped,
      uploadedCount: 0,
      downloadedCount: 0,
      syncedAtMs: null,
      error: user
        ? 'Cloud notes sync requires a verified Google email account.'
        : 'Sign in with Google in Settings to sync notes across devices.',
    };
  }

  const path = `users/${user.uid}/notes`;
  try {
    await ensureUserProfileDoc(user);
    const notesQuery = normalizedFilter
      ? query(
          collection(db, 'users', user.uid, 'notes'),
          where('ownerId', '==', user.uid),
          where('projectKey', '==', normalizedFilter),
          limit(MAX_USER_NOTES_QUERY),
        )
      : query(
          collection(db, 'users', user.uid, 'notes'),
          where('ownerId', '==', user.uid),
          limit(MAX_USER_NOTES_QUERY),
        );
    const snap = await getDocs(notesQuery);
    const remoteNotes: UserNoteRecord[] = [];
    for (const d of snap.docs) {
      const parsed = deserializeCloudUserNote(d.id, d.data() as Record<string, unknown>);
      if (parsed) remoteNotes.push(parsed);
    }

    const { merged, toUpload, downloadedCount } = mergeUserNotes(localScoped, remoteNotes);
    let uploadedCount = 0;

    for (const note of toUpload.slice(0, 20)) {
      const notePath = `users/${user.uid}/notes/${note.noteId}`;
      try {
        const existsRemote = remoteNotes.some((r) => r.noteId === note.noteId);
        if (existsRemote) {
          await updateDoc(doc(db, 'users', user.uid, 'notes', note.noteId), {
            title: note.title,
            body: note.body,
            tags: note.tags,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(doc(db, 'users', user.uid, 'notes', note.noteId), {
            ownerId: user.uid,
            projectKey: note.projectKey,
            title: note.title,
            body: note.body,
            tags: note.tags,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        note.syncedToCloud = true;
        uploadedCount += 1;
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.WRITE, notePath);
        } catch {
          // Keep unsynced local note intact for retry
        }
      }
    }

    const otherNotes = normalizedFilter
      ? localAll.filter((n) => n.projectKey !== normalizedFilter)
      : [];
    saveLocalUserNotes([...merged, ...otherNotes]);

    return {
      ok: true,
      notes: merged,
      uploadedCount,
      downloadedCount,
      syncedAtMs: Date.now(),
      error: null,
    };
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.LIST, path);
    } catch (wrapped) {
      return {
        ok: false,
        notes: localScoped,
        uploadedCount: 0,
        downloadedCount: 0,
        syncedAtMs: null,
        error: toSafeUserError(wrapped),
      };
    }
  }
}
