/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for Production Hub collaboration (#972):
 * notes (@mentions), attachment metadata validation, due-date reminder windows.
 */

import { resolveMentionedClerkIds, renderNoteMarkdownLite } from '@/lib/support/case-notifications-core';

export { resolveMentionedClerkIds, renderNoteMarkdownLite };

export const PROJECT_ATTACHMENT_MAX_BYTES = 16 * 1024 * 1024; // 16MB
export const PROJECT_ATTACHMENT_MAX_PER_TASK = 20;

/** Bound for the watchdog discovery scan's `lastRemindedAt` window (#1779). */
export const REMINDER_RECLAIM_TTL_MS = 30 * 60 * 1000; // 30 minutes

/**
 * Allowed EXACT MIME types for task attachments — every entry is compared
 * for exact equality, never a category or prefix match (cross-vendor review
 * round 2, HIGH finding). The prior `image/*` category (and an
 * `application/vnd.openxmlformats-officedocument` PREFIX covering all three
 * OOXML types at once) both let UploadThing's own accept expansion widen
 * past this list — `image/*` specifically included `image/svg+xml`, an
 * active-content / XSS vector (an inline `<svg><script>` payload rendered as
 * an "image"). Only raster/document types with no script execution surface
 * are listed. Note: there is no standard `image/jpg` MIME — browsers always
 * report `.jpg`/`.jpeg` files as `image/jpeg`.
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
 * Exact UploadThing route declaration for task attachments. Every key is an
 * EXACT MIME type from the allowlist above — including the four image
 * types — never a category (round-1 review finding 1 used the `image`
 * category key, but UploadThing expands that to the literal `image/*`
 * accept pattern, which still includes `image/svg+xml`; round-2 review
 * finding closes that gap). `pdf` remains a category because UploadThing
 * maps it 1:1 onto the single exact type `application/pdf` with no wildcard
 * risk. There is intentionally NO `blob` (any type) and NO broad `text`
 * (would accept `text/html`) route — UploadThing enforces these types
 * BEFORE presigning, so disallowed files are refused instead of being
 * uploaded first and rejected after the fact (cross-vendor review, finding 1).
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
 * Sanitized-at-rest invariant for note bodies (#972 AC; cross-vendor review
 * finding 4): strip control chars and remove HTML markup BEFORE persistence
 * so no consumer can be handed active markup, regardless of how it renders.
 * Repeats tag removal until stable so split tags ("<scr<b></b>ipt>") cannot
 * reassemble into markup after one pass.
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
 * Mention-notification idempotency key. Keyed on the PERSISTED note id so two
 * different notes with an identical excerpt prefix can never collapse into
 * one suppressed email (cross-vendor review, finding 11).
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
 * When `timeZone` is provided (the owning Event's timezone), T-7/T-1 are
 * classified by CALENDAR days in that timezone — "due tomorrow" means the due
 * date is the next local calendar day, regardless of the cron's UTC hour
 * (cross-vendor review, finding 9). Without a timezone the original elapsed-
 * UTC-hours behavior is preserved for existing callers/tests.
 *
 * Round 2 review (MEDIUM finding): the calendar-day comparison must run
 * BEFORE any instant-based check, and T-1 requires EXACTLY one calendar day
 * of difference (mirroring T-7's existing `=== 7` exactness) rather than
 * `<= 1` — the old `<= 1` mapped a due-TODAY task (0 calendar days away) to
 * "due tomorrow," a real mislabel whenever the cron's fixed 13:00 UTC firing
 * lands after local midnight in a far-ahead timezone (e.g. Kiritimati,
 * UTC+14) but before the due instant later that same local day. Only when
 * the due date's local calendar day has already fully elapsed (`days < 0`)
 * is the task overdue. A same-day task (`days === 0`) is never "overdue,"
 * full stop — regardless of what hour it currently is in the event's
 * timezone — and gets no reminder bucket at all (not yet due, not
 * "tomorrow" either). An earlier revision of this function special-cased
 * `days === 0` to also fall back to an instant comparison
 * (`dueAt.getTime() < now.getTime()`); the round-5 review below removed
 * that fallback for being inconsistent across timezones, and this comment
 * no longer describes it.
 *
 * Round 3 review (MEDIUM finding): `dueAt` is a LOGICAL calendar date, not a
 * genuine instant. A date-only picker value like `2026-08-04` is parsed
 * (project-task-forms.ts) as `2026-08-04T00:00:00.000Z` — the UTC year/
 * month/day IS the calendar date a human typed in, full stop. Re-deriving
 * "the due date's calendar day" by converting that UTC instant through the
 * event's timezone (as the round-2 fix did, via `calendarDaysBetween(now,
 * dueAt, timeZone)`) rolls the date backward by one calendar day for every
 * timezone WEST of UTC — e.g. `2026-08-04T00:00Z` read in America/New_York
 * (UTC-4) is local `2026-08-03T20:00`, so the due date silently became
 * "Aug 3." Timezones EAST of UTC never showed this because converting a
 * midnight-UTC instant forward can only land later the same day or the
 * next day, never earlier — which is why the round-2 fix (built and tested
 * against Kiritimati, UTC+14) shipped without catching it. The fix: only
 * `now` — a genuine instant — gets converted into the event's local
 * calendar day. `dueAt`'s own calendar day is read directly off its UTC
 * year/month/day and never re-derived through any timezone conversion, in
 * either direction. See the two-timezone regression coverage this round
 * added in project-collab-review-fixes.test.ts (Pacific/Kiritimati AND
 * America/New_York) so this can't quietly flip direction a third time.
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
    // #972 round 5 review, MEDIUM finding: same-day due dates are NOT yet
    // "overdue," full stop — no instant-vs-now fallback. The removed
    // `days === 0` special case compared the artificial midnight-UTC
    // `dueAt` instant against the real `now` instant, which made a
    // same-day-due task "overdue" at 9am in a timezone west of UTC (e.g.
    // America/New_York) but not yet overdue at 3am in a timezone east of
    // UTC (e.g. Pacific/Kiritimati) for the SAME wall-clock due date — an
    // inconsistency this area has been converging away from across 3
    // rounds of pure date-only semantics. `days < 0` (the due date's
    // calendar day has fully elapsed in the event's local calendar) is now
    // the only overdue trigger; `days === 0` falls through to `null` like
    // any other non-matching day count.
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
  // A claim stamped with exactly this `now` can only be this exact cron
  // invocation's own prior attempt (see #1755): real distinct sends use a
  // fresh `Date.now()` each run, so this only fires on an Inngest retry of
  // `scan-and-notify` with its memoized `now`, after a crash between the
  // claim and the send. Treat it as "claimed by us, not confirmed sent" and
  // retry, not as "already reminded" for a full day. Bounded: only helps
  // while Inngest still has retries left for this invocation (see spec's
  // "Scope of this fix").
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
 * #972 round 8 review, HIGH finding: pure confirm-gate for a one-shot
 * destructive UI action (attachment delete). The component must call
 * `requestConfirmation` when the destructive control is clicked — which
 * only records the pending target, it never triggers the destructive call
 * itself — and may only invoke the destructive action with the `confirmedId`
 * `resolveConfirmation` returns when the user affirmatively confirms.
 * Cancelling (or resolving with nothing pending) always yields a `null`
 * `confirmedId`, so no code path can reach the destructive action without an
 * explicit confirm step in between.
 */
export type ConfirmGateState = { pendingId: string | null };

export const CONFIRM_GATE_IDLE: ConfirmGateState = { pendingId: null };

/**
 * React `key` for `TaskDrawer` (#972 round 10 review, MEDIUM finding):
 * without a key tied to the selected task, switching from task A to task B
 * (or from an existing task to "create new") re-renders the SAME TaskDrawer
 * / TaskCollabPanel instance instead of unmounting it, so the previous
 * task's collaboration state (notes/attachments, any in-flight `reload()`)
 * can leak into the newly-selected task. A distinct key per (selectedTaskId,
 * creatingForStatus) pair forces React to remount fresh on every switch.
 * Extracted as a pure function so this exact keying decision is unit-
 * testable without rendering the component (this codebase has no
 * `@testing-library/react` wired in).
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
 * #972 round 8 review, MEDIUM finding: an upload-rejection error must
 * survive the `reload()` that follows it. `reload()` is shared by every
 * mutation in the task collab panel, and its success path resets the
 * banner-level `error` state — appropriate after e.g. a successful note
 * post, but it was ALSO unconditionally wiping a rejection message that had
 * just been set moments earlier for THIS SPECIFIC upload, so the user saw
 * the file silently disappear with no explanation. The fix is sequencing,
 * not suppression: a caller who just set a rejection message passes it
 * through as `pendingMessage`, and this function decides what `error`
 * should become once the reload itself has succeeded — the rejection
 * message survives instead of being clobbered by the generic "reload
 * succeeded, clear any old error" behavior. A reload with no pending
 * rejection message still clears prior errors exactly as before.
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
 * #972 round 8 review, MEDIUM finding: extract the post-upload rejection
 * message UploadThing's `onClientUploadComplete` callback surfaces via
 * `serverData.ok === false` (round-1 review finding 1 already added the
 * detection; this only isolates it into a pure, testable helper so the
 * error-survives-reload sequencing above can be verified without rendering
 * the component).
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
 * #972 round 8 review, MEDIUM finding: resolve a Clerk user id to a
 * displayable member the same way the project board already does for task
 * assignees (`project-board-manager.tsx` builds a `memberByClerkId` map via
 * `new Map(members.map((m) => [m.clerkUserId, m]))` and renders
 * `assignee.email`) — reused here so a task note's `authorClerkId` renders
 * the author's email instead of a bare, meaningless id. Returns `null` when
 * the id doesn't match any current event member (e.g. a former member) so
 * callers can fall back to a neutral label instead of showing nothing.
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
 * Whether the TaskDrawer's document-level Escape listener should close the
 * whole drawer (#972 round 11 review, HIGH). The drawer's attachment
 * ConfirmDialog (task-collab-panel.tsx) is a nested Radix dialog; Radix
 * calls `preventDefault()` on the Escape KeyboardEvent when ITS OWN overlay
 * consumes the key to dismiss (see radix-ui/primitives#3422). Without this
 * check, the drawer's own document-level listener still saw the same event
 * and closed the entire form underneath the dialog the user only meant to
 * cancel, silently discarding any unsaved task edits. Extracted as a pure
 * function (same reasoning as `computeTaskDrawerKey` above) so this exact
 * decision is unit-testable without rendering the component.
 */
export function shouldCloseDrawerOnEscape(event: {
  key: string;
  defaultPrevented: boolean;
}): boolean {
  return event.key === 'Escape' && !event.defaultPrevented;
}
