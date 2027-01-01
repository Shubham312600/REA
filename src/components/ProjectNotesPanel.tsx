import React, { useEffect, useState } from 'react';
import { Cloud, CloudOff, Edit3, Plus, RefreshCw, StickyNote, Trash2 } from 'lucide-react';
import type { User } from 'firebase/auth';
import { subscribeAuthState } from '../lib/firebase';
import { canSyncWithCloud } from '../features/ai/historyCloudSync';
import {
  NOTE_BODY_MAX_LEN,
  NOTE_TITLE_MAX_LEN,
  createUserNote,
  deleteUserNote,
  loadLocalUserNotes,
  normalizeProjectKey,
  syncUserNotesWithCloud,
  updateUserNote,
  type UserNoteRecord,
} from '../features/notes/userNotesCloudSync';
import { SectionHeader, StatusChip } from './WorkstationUI';

export function ProjectNotesPanel({
  projectKeySource,
  onMessage,
}: {
  projectKeySource: string;
  onMessage?: (msg: string) => void;
}) {
  const projectKey = normalizeProjectKey(projectKeySource);
  const [user, setUser] = useState<User | null>(null);
  const [notes, setNotes] = useState<UserNoteRecord[]>(() => loadLocalUserNotes(projectKey));
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  useEffect(() => {
    setNotes(loadLocalUserNotes(projectKey));
    setEditingId(null);
    setComposerOpen(false);
    setConfirmDeleteId(null);
  }, [projectKey]);

  useEffect(() => {
    return subscribeAuthState((nextUser) => {
      setUser(nextUser);
    });
  }, []);

  const cloudReady = canSyncWithCloud(user);

  const resetForm = () => {
    setTitle('');
    setBody('');
    setTagsText('');
    setEditingId(null);
    setComposerOpen(false);
  };

  const openEdit = (note: UserNoteRecord) => {
    setEditingId(note.noteId);
    setTitle(note.title);
    setBody(note.body);
    setTagsText(note.tags.join(', '));
    setComposerOpen(true);
    setStatusError(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusError(null);
    setBusy(true);
    try {
      const res = editingId
        ? await updateUserNote(editingId, { title, body, tags: tagsText })
        : await createUserNote({ projectKey, title, body, tags: tagsText });
      if (!res.ok) {
        setStatusError(res.error ?? 'Could not save note.');
        return;
      }
      setNotes(loadLocalUserNotes(projectKey));
      resetForm();
      if (res.error) {
        setStatusError(res.error);
      } else {
        onMessage?.(res.synced ? 'Note saved & synced to cloud.' : 'Note saved locally.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (noteId: string) => {
    setBusy(true);
    setStatusError(null);
    try {
      const res = await deleteUserNote(noteId);
      setNotes(loadLocalUserNotes(projectKey));
      setConfirmDeleteId(null);
      if (res.error) {
        setStatusError(res.error);
      } else {
        onMessage?.(res.synced ? 'Note deleted from device & cloud.' : 'Note deleted locally.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    setBusy(true);
    setStatusError(null);
    try {
      const res = await syncUserNotesWithCloud(projectKey);
      setNotes(res.notes);
      if (!res.ok) {
        setStatusError(res.error);
      } else {
        onMessage?.(
          `Notes synced (${res.uploadedCount} uploaded, ${res.downloadedCount} downloaded).`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-outline-variant bg-surface-low rea-surface-card p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <SectionHeader
          title={`Investigation Notes (${notes.length})`}
          icon={<StickyNote className="h-4 w-4 text-primary" />}
        />
        <div className="flex items-center gap-2 flex-wrap">
          <StatusChip
            label={cloudReady ? 'Cloud ready' : 'Local only'}
            tone={cloudReady ? 'ready' : 'secondary'}
          />
          {cloudReady && (
            <button
              type="button"
              disabled={busy}
              onClick={handleSync}
              className="rea-press h-8 px-2.5 rounded-lg border border-outline-variant bg-surface-container text-[11px] font-medium text-ink-primary flex items-center gap-1.5 hover:bg-surface-high disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />
              Sync
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (composerOpen && !editingId) {
                resetForm();
              } else {
                setEditingId(null);
                setTitle('');
                setBody('');
                setTagsText('');
                setComposerOpen(true);
                setStatusError(null);
              }
            }}
            className="rea-press h-8 px-2.5 rounded-lg bg-primary text-on-primary text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Note
          </button>
        </div>
      </div>

      {statusError && (
        <div className="rounded-lg border border-caution/40 bg-caution-container/25 px-3 py-2 text-[11px] text-caution">
          {statusError}
        </div>
      )}

      {composerOpen && (
        <form onSubmit={handleSave} className="rounded-lg border border-outline-variant bg-surface-container p-3 flex flex-col gap-2">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={NOTE_TITLE_MAX_LEN}
            placeholder="Note title…"
            className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary focus:outline-none focus:border-primary"
          />
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={NOTE_BODY_MAX_LEN}
            rows={3}
            placeholder="Observations, class references, hashes…"
            className="rounded-lg border border-outline-variant bg-surface p-2.5 text-xs font-mono-code text-ink-primary focus:outline-none focus:border-primary resize-y"
          />
          <input
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="Tags (comma-separated, up to 10)…"
            className="h-8 rounded-lg border border-outline-variant bg-surface px-2.5 text-[11px] text-ink-primary focus:outline-none focus:border-primary"
          />
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={resetForm}
              className="rea-press h-8 px-3 rounded-lg border border-outline-variant bg-surface text-[11px] text-ink-secondary hover:text-ink-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !title.trim()}
              className="rea-press h-8 px-3 rounded-lg bg-primary text-on-primary text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
            >
              {editingId ? 'Save Changes' : 'Save Note'}
            </button>
          </div>
        </form>
      )}

      {notes.length === 0 ? (
        <p className="text-xs text-ink-secondary">
          No notes saved for this project yet. Notes stay available offline and sync privately to your verified Google account when signed in.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {notes.map((note) => (
            <div
              key={note.noteId}
              className="rounded-lg border border-outline-variant/70 bg-surface-container p-3 flex flex-col gap-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-ink-primary break-words">{note.title}</div>
                  <div className="text-[10px] font-mono-code text-ink-secondary flex items-center gap-1.5 mt-0.5">
                    {note.syncedToCloud ? (
                      <><Cloud className="h-3 w-3 text-ready" /> Cloud synced</>
                    ) : (
                      <><CloudOff className="h-3 w-3 text-ink-secondary" /> Local only</>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Edit note"
                    onClick={() => openEdit(note)}
                    className="rea-press p-1.5 rounded-md text-ink-secondary hover:bg-surface-high hover:text-ink-primary cursor-pointer"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  {confirmDeleteId === note.noteId ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDelete(note.noteId)}
                      className="rea-press px-2 py-1 rounded-md bg-error-container text-error text-[10px] font-semibold cursor-pointer"
                    >
                      Confirm
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label="Delete note"
                      onClick={() => setConfirmDeleteId(note.noteId)}
                      className="rea-press p-1.5 rounded-md text-error hover:bg-error-container/40 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
              {note.body && (
                <p className="text-xs font-mono-code text-ink-secondary whitespace-pre-wrap break-words">
                  {note.body}
                </p>
              )}
              {note.tags.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {note.tags.map((tag) => (
                    <StatusChip key={tag} label={tag} tone="secondary" />
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
