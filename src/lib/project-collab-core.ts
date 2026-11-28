/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Provide pure Production Hub collaboration helpers for mentions, attachment validation, and
 * reminder windows.
 */

import { resolveMentionedClerkIds, renderNoteMarkdownLite } from '@/lib/support/case-notifications-core';

export { resolveMentionedClerkIds, renderNoteMarkdownLite };

export const PROJECT_ATTACHMENT_MAX_BYTES = 16 * 1024 * 1024; // 16MB
export const PROJECT_ATTACHMENT_MAX_PER_TASK = 20;

/** Bound the watchdog discovery scan by the lastRemindedAt window. */
export const REMINDER_RECLAIM_TTL_MS = 30 * 60 * 1000; // 30 minutes

/**
 * Allow task attachments only when their exact MIME type is listed; wildcard image or document
 * families could admit active content such as SVG scripts.
 */
const ALLOWED_ATTACHMENT_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/zip',
  'application/json',
] as const satisfies readonly string[];

const ALLOWED_ATTACHMENT_CONTENT_TYPE_SET: ReadonlySet<string> = new Set(
  ALLOWED_ATTACHMENT_CONTENT_TYPES
);

export function isAllowedAttachmentContentType(contentType: string): boolean {
  const ct = contentType.trim().toLowerCase();
  if (!ct) return false;
  return ALLOWED_ATTACHMENT_CONTENT_TYPE_SET.has(ct);
}

function isAllowedAttachmentSize(sizeBytes: number): boolean {
  return Number.isFinite(sizeBytes) && sizeBytes > 0 && sizeBytes <= PROJECT_ATTACHMENT_MAX_BYTES;
}

/**
 * Declare task attachment routes with exact MIME types so UploadThing rejects disallowed content
 * before presigning. Avoid broad image, text, and blob categories that admit SVG scripts or HTML;
 * the PDF category is safe because it maps to one exact type.
 */
export const PROJECT_ATTACHMENT_UPLOADTHING_ROUTES = {
  'image/png': { maxFileSize: '8MB', maxFileCount: 5 },
  'image/jpeg': { maxFileSize: '8MB', maxFileCount: 5 },
  'image/gif': { maxFileSize: '8MB', maxFileCount: 5 },
  'image/webp': { maxFileSize: '8MB', maxFileCount: 5 },
  pdf: { maxFileSize: '16MB', maxFileCount: 5 },
  'text/plain': { maxFileSize: '2MB', maxFileCount: 5 },
  'text/csv': { maxFileSize: '2MB', maxFileCount: 5 },
  'application/msword': { maxFileSize: '16MB', maxFileCount: 5 },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    maxFileSize: '16MB',
    maxFileCount: 5,
  },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    maxFileSize: '16MB',
    maxFileCount: 5,
  },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': {
    maxFileSize: '16MB',
    maxFileCount: 5,
  },
  'application/vnd.ms-excel': { maxFileSize: '16MB', maxFileCount: 5 },
  'application/vnd.ms-powerpoint': { maxFileSize: '16MB', maxFileCount: 5 },
  'application/zip': { maxFileSize: '16MB', maxFileCount: 5 },
  'application/json': { maxFileSize: '2MB', maxFileCount: 5 },
} as const;

export type UploadCandidateFile = { name: string; size: number; type: string };

/**
 * Validate client-declared upload candidates BEFORE presigning (defense in
 * depth on top of the exact route declaration — `type` is client-supplied).
 * Checks MIME allowlist, per-file size, and the per-task attachment cap.
 */
export function validateUploadCandidateFiles(
  files: readonly UploadCandidateFile[],
  currentAttachmentCount: number
): { ok: true } | { ok: false; error: string } {
  if (files.length === 0) {
    return { ok: false, error: 'No files to upload' };
  }
  if (currentAttachmentCount + files.length > PROJECT_ATTACHMENT_MAX_PER_TASK) {
    return {
      ok: false,
      error: `Task cannot exceed ${PROJECT_ATTACHMENT_MAX_PER_TASK} attachments`,
    };
  }
  for (const file of files) {
    if (!isAllowedAttachmentContentType(file.type || '')) {
      return { ok: false, error: `File type not allowed: ${file.type || 'unknown'}` };
    }
    if (!isAllowedAttachmentSize(file.size)) {
      return {
        ok: false,
        error: `File must be between 1 byte and ${PROJECT_ATTACHMENT_MAX_BYTES} bytes`,
      };
    }
  }
  return { ok: true };
}

export type AttachmentMetaInput = {
  filename: string;
  contentType: string;
  url: string;
  sizeBytes: number;
};

export function parseAttachmentMeta(
  input: Partial<AttachmentMetaInput>
): { ok: true; value: AttachmentMetaInput } | { ok: false; error: string } {
  const filename = (input.filename ?? '').trim();
  if (!filename || filename.length > 255) {
    return { ok: false, error: 'Attachment filename is required (max 255 chars)' };
  }
  const contentType = (input.contentType ?? '').trim();
  if (!isAllowedAttachmentContentType(contentType)) {
    return { ok: false, error: 'File type is not allowed' };
  }
  const sizeBytes = Number(input.sizeBytes);
  if (!isAllowedAttachmentSize(sizeBytes)) {
    return { ok: false, error: `File must be between 1 byte and ${PROJECT_ATTACHMENT_MAX_BYTES} bytes` };
  }
  const url = (input.url ?? '').trim();
  if (!url || !isAllowedUploadThingUrl(url)) {
    return { ok: false, error: 'Attachment URL must be an UploadThing https URL' };
  }
  return {
    ok: true,
    value: { filename, contentType, url, sizeBytes },
  };
}

/** SSRF / spoof guard: only accept UploadThing-hosted file URLs. */
export function isAllowedUploadThingUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'utfs.io' ||
      host.endsWith('.utfs.io') ||
      host === 'uploadthing.com' ||
      host.endsWith('.uploadthing.com') ||
      host.endsWith('.ufs.sh')
    );
  } catch {
    return false;
  }
}

const PROJECT_NOTE_MAX_CHARS = 8000;

/**
 * C0 controls (U+0000–U+001F) and DEL/C1 (U+007F–U+009F), except tab/LF/CR
 * (kept so multi-line notes stay usable). Mirrors input-security's rule
 * without importing a server-oriented module into this client-safe helper.
 */
const NOTE_CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/** Real HTML tag shapes (`<tag …>`, `</tag>`, `<!-- -->`); leaves "a < b" alone. */
const NOTE_HTML_TAG_RE = /<\/?[a-z][^<>]*>|<!--[\s\S]*?-->/gi;

/**
 * Strip control characters and repeatedly remove HTML tags from task notes before persistence so
 * split markup cannot reassemble into active content for any consumer.
 */
export function sanitizeNoteBody(raw: string): string {
  let s = raw.replace(NOTE_CONTROL_CHAR_RE, '');
  for (let i = 0; i < 10; i += 1) {
    const next = s.replace(NOTE_HTML_TAG_RE, '');
    if (next === s) break;
    s = next;
  }
  // Anything that still looks like the start of a tag loses its "<" so an
  // unterminated fragment ("<script src=…" with no ">") can never later be
  // completed into markup by a downstream consumer. "a < b" is untouched.
  s = s.replace(/<(?=\/?[a-z!])/gi, '');
  return s.trim();
}

export function parseNoteBody(
  raw: string
): { ok: true; value: string } | { ok: false; error: string } {
  const body = sanitizeNoteBody(raw);
  if (!body) return { ok: false, error: 'Note body is required' };
  if (body.length > PROJECT_NOTE_MAX_CHARS) {
    return { ok: false, error: `Note must be at most ${PROJECT_NOTE_MAX_CHARS} characters` };
  }
  return { ok: true, value: body };
}

/**
 * Build mention-notification idempotency from the persisted note ID so separate notes with
 * identical excerpt prefixes cannot suppress each other.
 */
export function projectTaskMentionIdempotencyKey(
  taskId: string,
  recipientClerkId: string,
  noteId: string
): string {
  return `project-task-mention-${taskId}-${recipientClerkId}-${noteId}`;
}

/**
 * Due-date reminder window classification relative to `now`.
 * - `t7`: due within (6d, 7d] window for T-7 reminder
 * - `t1`: due within (0, 1d] for T-1
 * - `overdue`: dueAt < now and not completed
 *
 * Callers still enforce lastRemindedAt idempotency.
 */
export type ProjectReminderKind = 't7' | 't1' | 'overdue';

/**
 * Calendar date (y/m/d) of an instant in an IANA timezone, encoded as a UTC
 * midnight epoch so two results subtract into whole calendar days. Falls back
 * to UTC when the timezone string is invalid.
 */
function calendarDateEpoch(at: Date, timeZone: string): number {
  let parts: { year: number; month: number; day: number } | null = null;
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
    const m = formatted.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      parts = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
    }
  } catch {
    parts = null;
  }
  if (!parts) {
    return Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

/** Whole calendar days from `from` to `to` in `timeZone` (negative = past). */
export function calendarDaysBetween(from: Date, to: Date, timeZone: string): number {
  const dayMs = 24 * 60 * 60 * 1000;
  return Math.round(
    (calendarDateEpoch(to, timeZone) - calendarDateEpoch(from, timeZone)) / dayMs
  );
}

/**
 * Classify T-7 and T-1 reminders by exact calendar-day distance in the event timezone, converting
 * only the real current instant while reading the date-only dueAt from its UTC date fields.
 * Same-day tasks are neither tomorrow nor overdue, completed local days are overdue, and callers
 * without a timezone retain elapsed-UTC behavior.
 */
export function classifyProjectTaskReminder(
  dueAt: Date | null,
  completedAt: Date | null,
  now: Date = new Date(),
  timeZone?: string | null
): ProjectReminderKind | null {
  if (!dueAt || completedAt) return null;
  if (timeZone) {
    const dayMs = 24 * 60 * 60 * 1000;
    // `dueAt`'s calendar day is fixed at its own UTC year/month/day (the
    // as-authored logical date) — never re-derived by converting the
    // instant through `timeZone`. Only `now` (a genuine instant) gets
    // localized, via the same `calendarDateEpoch` helper `calendarDaysBetween`
    // uses for both sides.
    const dueDateEpoch = Date.UTC(
      dueAt.getUTCFullYear(),
      dueAt.getUTCMonth(),
      dueAt.getUTCDate()
    );
    const nowLocalEpoch = calendarDateEpoch(now, timeZone);
    const days = Math.round((dueDateEpoch - nowLocalEpoch) / dayMs);
    // Classify same-day due dates as due today, never overdue. Compare calendar days in the event
    // timezone rather than a synthetic midnight UTC instant.
    if (days < 0) return 'overdue';
    if (days === 1) return 't1';
    if (days === 7) return 't7';
    return null;
  }
  const ms = dueAt.getTime() - now.getTime();
  if (ms < 0) return 'overdue';
  const dayMs = 24 * 60 * 60 * 1000;
  if (ms <= dayMs) return 't1';
  if (ms <= 7 * dayMs && ms > 6 * dayMs) return 't7';
  return null;
}

/**
 * Whether a reminder of `kind` may still be sent given lastRemindedAt.
 * - Never re-send the same calendar day.
 * - Overdue nudges at most once every 2 days.
 */
export function maySendProjectReminder(
  kind: ProjectReminderKind,
  lastRemindedAt: Date | null,
  now: Date = new Date()
): boolean {
  if (!lastRemindedAt) return true;
  const elapsed = now.getTime() - lastRemindedAt.getTime();
  // Treat a reminder claim stamped with this invocation's memoized time as its own retry after a
  // crash, and retry the send while that invocation still has attempts.
  const dayMs = 24 * 60 * 60 * 1000;
  if (elapsed === 0) return true;
  if (kind === 'overdue') return elapsed >= 2 * dayMs;
  // t7 / t1: once per due window (do not re-fire same day)
  return elapsed >= dayMs;
}

export type ActivityTrailItem =
  | {
      kind: 'note';
      id: string;
      at: string;
      authorClerkId: string;
      bodyMarkdown: string;
      mentionedClerkIds: string[];
    }
  | {
      kind: 'system';
      id: string;
      at: string;
      name: string;
      summary: string;
    };

/** Merge notes + system activity events newest-first. */
export function mergeTaskActivityTrail(
  notes: Array<{
    id: string;
    createdAt: string | Date;
    authorClerkId: string;
    bodyMarkdown: string;
    mentionedClerkIds: string[];
  }>,
  systemEvents: Array<{ id: string; createdAt: string | Date; name: string; summary: string }>
): ActivityTrailItem[] {
  const items: ActivityTrailItem[] = [
    ...notes.map((n) => ({
      kind: 'note' as const,
      id: n.id,
      at: typeof n.createdAt === 'string' ? n.createdAt : n.createdAt.toISOString(),
      authorClerkId: n.authorClerkId,
      bodyMarkdown: n.bodyMarkdown,
      mentionedClerkIds: n.mentionedClerkIds,
    })),
    ...systemEvents.map((e) => ({
      kind: 'system' as const,
      id: e.id,
      at: typeof e.createdAt === 'string' ? e.createdAt : e.createdAt.toISOString(),
      name: e.name,
      summary: e.summary,
    })),
  ];
  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return items;
}

/**
 * Require an explicit confirmation result before invoking a destructive attachment action;
 * cancellation always resolves without a target.
 */
export type ConfirmGateState = { pendingId: string | null };

export const CONFIRM_GATE_IDLE: ConfirmGateState = { pendingId: null };

/**
 * Key TaskDrawer by the selected task and creation status so switching tasks remounts collaboration
 * state and discards stale in-flight data.
 */
export function computeTaskDrawerKey(
  selectedTaskId: string | null,
  creatingForStatus: string | null
): string {
  return selectedTaskId ?? `new-${creatingForStatus ?? 'unknown'}`;
}

export function requestConfirmation(id: string): ConfirmGateState {
  return { pendingId: id };
}

export function resolveConfirmation(
  state: ConfirmGateState,
  confirmed: boolean
): { confirmedId: string | null; next: ConfirmGateState } {
  return {
    confirmedId: confirmed && state.pendingId !== null ? state.pendingId : null,
    next: CONFIRM_GATE_IDLE,
  };
}

/**
 * Preserve a new upload-rejection message across the following reload while ordinary successful
 * reloads continue to clear earlier errors.
 */
export function nextCollabErrorState(
  loadSuccess: boolean,
  loadError: string | undefined,
  pendingMessage: string | null
): string | null {
  if (!loadSuccess) return loadError ?? 'Failed to load activity';
  return pendingMessage;
}

/**
 * Extract UploadThing's server-side rejection message into a pure helper so upload error sequencing
 * can be tested without rendering the component.
 */
export function extractUploadRejectionMessage(
  res: ReadonlyArray<{ serverData?: { ok: boolean; error?: string } | null }> | undefined
): string | null {
  const rejected = res?.find((r) => r.serverData && r.serverData.ok === false);
  if (rejected && rejected.serverData && rejected.serverData.ok === false) {
    return rejected.serverData.error || 'Upload was rejected';
  }
  return null;
}

/**
 * Resolve a task-note author to an active event member email, returning null for missing or former
 * members so callers can use a neutral label.
 */
export function buildMemberByClerkId<T extends { clerkUserId: string }>(
  members: readonly T[]
): Map<string, T> {
  return new Map(members.map((m) => [m.clerkUserId, m]));
}

export function resolveMemberDisplay<T extends { clerkUserId: string; email: string }>(
  clerkId: string,
  memberByClerkId: ReadonlyMap<string, T>
): string | null {
  return memberByClerkId.get(clerkId)?.email ?? null;
}

/**
 * Keep the TaskDrawer open when its nested Radix confirmation dialog consumes Escape; close it only
 * for an unhandled Escape event.
 */
export function shouldCloseDrawerOnEscape(event: {
  key: string;
  defaultPrevented: boolean;
}): boolean {
  return event.key === 'Escape' && !event.defaultPrevented;
}
