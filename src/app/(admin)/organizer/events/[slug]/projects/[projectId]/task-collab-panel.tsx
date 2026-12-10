'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import { FileText, Paperclip, Trash2 } from 'lucide-react';
import {
  buildMemberByClerkId,
  CONFIRM_GATE_IDLE,
  extractUploadRejectionMessage,
  mergeTaskActivityTrail,
  nextCollabErrorState,
  renderNoteMarkdownLite,
  requestConfirmation,
  resolveConfirmation,
  resolveMemberDisplay,
  type ConfirmGateState,
} from '@/lib/project-collab-core';
import { UploadButton } from '@/components/uploadthing';
import {
  addTaskNoteAction,
  deleteTaskAttachmentAction,
  listTaskCollabAction,
} from '../task-collab-actions';
// Reuse the shared ConfirmDialog for a labeled, focus-trapped destructive-action confirmation
// rather than introducing another dialog implementation.
import ConfirmDialog from '../../schedule/components/confirm-dialog';
import type { TeamMemberOption } from './project-board-manager';

type NoteRow = {
  id: string;
  bodyMarkdown: string;
  authorClerkId: string;
  mentionedClerkIds: string[];
  createdAt: string;
};

type AttachmentRow = {
  id: string;
  filename: string;
  contentType: string;
  url: string;
  sizeBytes: number;
  uploadedByClerkId: string | null;
  createdAt: string;
};

type SystemEventRow = {
  id: string;
  name: string;
  summary: string;
  createdAt: string;
};

export default function TaskCollabPanel({
  slug,
  eventId,
  taskId,
  readOnly,
  members,
}: {
  slug: string;
  eventId: string;
  taskId: string;
  readOnly: boolean;
  members: TeamMemberOption[];
}) {
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [attachments, setAttachments] = useState<AttachmentRow[]>([]);
  const [systemEvents, setSystemEvents] = useState<SystemEventRow[]>([]);
  const [noteDraft, setNoteDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Track first load separately from an empty result so a slow request cannot flash false no-files or
  // no-activity messages.
  const [hasLoaded, setHasLoaded] = useState(false);
  // Track load failure independently from loaded-empty state so errors do not masquerade as empty
  // lists. Only loading sets this flag; note or upload failures must not hide an otherwise valid
  // empty result.
  const [loadFailed, setLoadFailed] = useState(false);
  const [isPending, startTransition] = useTransition();
  // Route attachment deletion through the shared confirmation state machine so a trash-icon click
  // cannot directly perform the destructive action.
  const [deleteGate, setDeleteGate] = useState<ConfirmGateState>(CONFIRM_GATE_IDLE);

  const memberByClerkId = useMemo(() => buildMemberByClerkId(members), [members]);

  // Carry a newly set rejection message through reload so generic successful-load handling cannot
  // erase it. Delegate the precedence rule to nextCollabErrorState.
  const reload = useCallback(
    (pendingRejectionMessage: string | null = null) => {
      startTransition(async () => {
        const result = await listTaskCollabAction(slug, eventId, taskId);
        if (!result.success || !result.data) {
          setError(nextCollabErrorState(false, result.error, pendingRejectionMessage));
          setLoadFailed(true);
          setHasLoaded(true);
          return;
        }
        setNotes(result.data.notes);
        setAttachments(result.data.attachments);
        setSystemEvents(result.data.systemEvents);
        setError(nextCollabErrorState(true, undefined, pendingRejectionMessage));
        setLoadFailed(false);
        setHasLoaded(true);
      });
    },
    [slug, eventId, taskId]
  );

  useEffect(() => {
    reload();
  }, [reload]);

  const trail = mergeTaskActivityTrail(notes, systemEvents);

  const submitNote = () => {
    if (!noteDraft.trim()) return;
    startTransition(async () => {
      const result = await addTaskNoteAction(slug, eventId, taskId, noteDraft);
      if (!result.success) {
        setError(result.error || 'Failed to add note');
        return;
      }
      setNoteDraft('');
      reload();
    });
  };

  const removeAttachment = (attachmentId: string) => {
    startTransition(async () => {
      const result = await deleteTaskAttachmentAction(slug, eventId, attachmentId);
      if (!result.success) {
        setError(result.error || 'Failed to remove attachment');
        return;
      }
      reload();
    });
  };

  // Request confirmation from the trash button; only the confirmation result may call
  // removeAttachment.
  const requestRemoveAttachment = (attachmentId: string) => {
    setDeleteGate(requestConfirmation(attachmentId));
  };
  const attachmentPendingDelete = attachments.find((a) => a.id === deleteGate.pendingId) ?? null;
  const confirmRemoveAttachment = () => {
    const { confirmedId, next } = resolveConfirmation(deleteGate, true);
    setDeleteGate(next);
    if (confirmedId) removeAttachment(confirmedId);
  };
  const cancelRemoveAttachment = () => {
    const { next } = resolveConfirmation(deleteGate, false);
    setDeleteGate(next);
  };

  return (
    <div className="space-y-4 border-t border-gray-800 pt-4">
      <div>
        <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">
          <Paperclip className="h-3.5 w-3.5" aria-hidden={true} /> Attachments
        </h3>
        {!hasLoaded && (
          <p className="text-xs text-gray-600">Loading…</p>
        )}
        {hasLoaded && !loadFailed && attachments.length === 0 && (
          <p className="text-xs text-gray-600">No files yet.</p>
        )}
        <ul className="space-y-1.5">
          {attachments.map((a) => (
            <li
              key={a.id}
              className="flex items-center justify-between gap-2 rounded-md border border-gray-800 bg-gray-950/60 px-2 py-1.5 text-xs"
            >
              <a
                href={a.url}
                target="_blank"
                rel="noopener noreferrer"
                className="min-w-0 truncate text-blue-300 hover:underline"
              >
                {a.filename}
              </a>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => requestRemoveAttachment(a.id)}
                  disabled={isPending}
                  aria-label={`Remove ${a.filename}`}
                  // Pad the 14px icon by 6px on each side to provide a 26×26px target above the WCAG 2.2 minimum of
                  // 24×24px.
                  className="inline-flex shrink-0 rounded-lg p-1.5 text-gray-500 hover:bg-red-900/50 hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-red-500 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden={true} />
                </button>
              )}
            </li>
          ))}
        </ul>
        {!readOnly && (
          <div className="mt-2">
            <UploadButton
              endpoint="projectTaskAttachment"
              input={{ taskId }}
              onClientUploadComplete={(res) => {
                // Surface server-side upload rejection and pass its message through reload. Otherwise a successful
                // refresh could immediately clear the reason the uploaded file disappeared.
                const rejectionMessage = extractUploadRejectionMessage(res);
                if (rejectionMessage) setError(rejectionMessage);
                reload(rejectionMessage);
              }}
              onUploadError={(e) => setError(e.message)}
              appearance={{
                button:
                  'ut-ready:bg-gray-800 ut-uploading:bg-gray-700 text-xs text-gray-200 rounded-md px-3 py-1.5',
                allowedContent: 'text-[10px] text-gray-500',
              }}
            />
          </div>
        )}
      </div>

      <div>
        <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">
          <FileText className="h-3.5 w-3.5" aria-hidden={true} /> Notes & activity
        </h3>
        {!readOnly && (
          <div className="mb-3 space-y-2">
            <textarea
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              rows={3}
              maxLength={8000}
              placeholder="Add a note… use @email@domain or @user_… to mention"
              aria-label="Add a note"
              className="w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={submitNote}
              disabled={isPending || !noteDraft.trim()}
              className="rounded-lg bg-gray-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-600 disabled:opacity-50"
            >
              Post note
            </button>
          </div>
        )}

        {error && (
          <p className="mb-2 text-xs text-red-400">{error}</p>
        )}

        <ul className="max-h-64 space-y-2 overflow-y-auto">
          {trail.map((item) =>
            item.kind === 'note' ? (
              <li
                key={`note-${item.id}`}
                className="rounded-md border border-gray-800 bg-gray-950/40 px-3 py-2 text-xs text-gray-300"
              >
                <div className="mb-1 flex items-center gap-1.5 text-[10px] text-gray-500">
                  {/*
                   * Resolve note authors through the same member map as task assignees. Use a neutral fallback when
                   * the author is no longer a member.
                   */}
                  <span className="font-medium text-gray-400">
                    {resolveMemberDisplay(item.authorClerkId, memberByClerkId) ?? 'Former member'}
                  </span>
                  <span aria-hidden={true}>·</span>
                  <span>{new Date(item.at).toLocaleString()}</span>
                </div>
                <div
                  className="prose-invert text-sm leading-snug"
                  dangerouslySetInnerHTML={{
                    __html: renderNoteMarkdownLite(item.bodyMarkdown),
                  }}
                />
              </li>
            ) : (
              <li
                key={`sys-${item.id}`}
                className="rounded-md border border-dashed border-gray-800 px-3 py-2 text-[11px] text-gray-500"
              >
                <span className="text-gray-400">{item.summary}</span>
                <span className="ml-2">{new Date(item.at).toLocaleString()}</span>
              </li>
            )
          )}
          {!hasLoaded && (
            <li className="text-xs text-gray-600">Loading…</li>
          )}
          {hasLoaded && !loadFailed && trail.length === 0 && (
            <li className="text-xs text-gray-600">No activity yet.</li>
          )}
        </ul>
      </div>

      {/*
       * Perform destructive attachment deletion only from this dialog's confirmed action, never directly
       * from the trash button.
       */}
      <ConfirmDialog
        open={attachmentPendingDelete !== null}
        title="Remove attachment?"
        description={
          attachmentPendingDelete
            ? `Remove "${attachmentPendingDelete.filename}"? This deletes the file and cannot be undone.`
            : ''
        }
        onConfirm={confirmRemoveAttachment}
        onCancel={cancelRemoveAttachment}
        isDangerous
      />
    </div>
  );
}
