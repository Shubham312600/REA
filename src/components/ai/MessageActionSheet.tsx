import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Pencil, Send, X } from 'lucide-react';
import type { AiChatMessage } from '../../features/ai/reaAgentClient';
import {
  canCopyChatMessage,
  canEditChatMessage,
  getMessageClipboardText,
} from '../../features/ai/messageActions';

interface MessageActionSheetProps {
  message: AiChatMessage | null;
  isRunning: boolean;
  onClose: () => void;
  onCopy: (message: AiChatMessage) => void;
  onStartEdit: (message: AiChatMessage) => void;
}

export function MessageActionSheet({
  message,
  isRunning,
  onClose,
  onCopy,
  onStartEdit,
}: MessageActionSheetProps) {
  useEffect(() => {
    if (!message) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [message, onClose]);

  if (!message) return null;

  const canCopy = canCopyChatMessage(message);
  const canEdit = canEditChatMessage(message, isRunning);
  const preview = getMessageClipboardText(message).replace(/\s+/g, ' ').trim();
  const roleLabel =
    message.role === 'user'
      ? 'Your message'
      : message.role === 'assistant'
        ? 'AI reply'
        : 'Error message';

  const sheet = (
    <div
      className="rea-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[2px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Message actions"
      onClick={onClose}
    >
      <div
        className="rea-pop rea-surface-overlay w-full max-w-sm rounded-2xl border border-outline-variant bg-surface p-3 flex flex-col gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2 px-1 pb-1 border-b border-outline-variant/60">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
              {roleLabel}
            </div>
            {preview && (
              <div className="text-xs text-ink-primary line-clamp-2 mt-0.5 break-words">
                {preview}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close message actions"
            className="rea-press h-7 w-7 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container shrink-0 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col gap-1">
          <button
            type="button"
            disabled={!canCopy}
            onClick={() => {
              onCopy(message);
              onClose();
            }}
            className="rea-press w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-ink-primary hover:bg-surface-container disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <Copy className="h-4 w-4 text-primary shrink-0" />
            <div className="min-w-0">
              <div>Copy message</div>
              <div className="text-[11px] font-normal text-ink-secondary">
                Copy full text to clipboard
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={!canEdit}
            onClick={() => {
              onStartEdit(message);
              onClose();
            }}
            className="rea-press w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-ink-primary hover:bg-surface-container disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <Pencil className="h-4 w-4 text-primary shrink-0" />
            <div className="min-w-0">
              <div>Edit message</div>
              <div className="text-[11px] font-normal text-ink-secondary">
                {isRunning
                  ? 'Wait for the current reply to finish'
                  : message.role === 'user'
                    ? 'Edit your prompt or save & resend'
                    : 'Update this message in chat history'}
              </div>
            </div>
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(sheet, document.body) : sheet;
}

interface MessageEditDialogProps {
  message: AiChatMessage | null;
  onCancel: () => void;
  onSave: (message: AiChatMessage, newText: string, resend: boolean) => void;
}

export function MessageEditDialog({ message, onCancel, onSave }: MessageEditDialogProps) {
  const [draft, setDraft] = useState(message?.text ?? '');

  useEffect(() => {
    setDraft(message?.text ?? '');
  }, [message?.id, message?.text]);

  useEffect(() => {
    if (!message) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [message, onCancel]);

  if (!message) return null;

  const isUser = message.role === 'user';
  const trimmed = draft.trim();
  const canSubmit = trimmed.length > 0;

  const dialog = (
    <div
      className="rea-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Edit message"
      onClick={onCancel}
    >
      <div
        className="rea-pop rea-surface-overlay w-full max-w-lg rounded-2xl border border-outline-variant bg-surface p-4 flex flex-col gap-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-display text-sm font-bold text-ink-primary">
            <Pencil className="h-4 w-4 text-primary shrink-0" />
            <span>{isUser ? 'Edit Your Message' : 'Edit AI Reply'}</span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel edit"
            className="rea-press h-7 w-7 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={5}
          autoFocus
          aria-label="Edited message text"
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSubmit) {
              e.preventDefault();
              onSave(message, trimmed, isUser);
            }
          }}
          className="w-full min-h-[112px] max-h-[50vh] resize-y rounded-xl border border-outline-variant bg-surface-low px-3 py-2.5 text-sm leading-relaxed text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />

        {isUser && (
          <p className="text-[11px] text-ink-secondary leading-snug m-0">
            Save keeps the thread as-is. Save &amp; Resend updates this prompt and asks REA AI again.
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rea-btn rounded-xl border border-outline-variant bg-surface px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => onSave(message, trimmed, false)}
            className={`rea-btn inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              isUser
                ? 'border border-outline-variant bg-surface-container text-ink-primary hover:bg-surface-high'
                : 'rea-btn-primary bg-primary text-on-primary hover:opacity-95'
            }`}
          >
            <Check className="h-3.5 w-3.5" />
            Save
          </button>
          {isUser && (
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => onSave(message, trimmed, true)}
              className="rea-btn rea-btn-primary inline-flex items-center gap-1.5 rounded-xl bg-primary text-on-primary px-3.5 py-1.5 text-xs font-semibold cursor-pointer hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Send className="h-3.5 w-3.5" />
              Save &amp; Resend
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
}
