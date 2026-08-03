/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Cross-vendor review fixes for #972 (PR #1025) — pure-helper coverage:
 * - finding 1: exact MIME routes (no `blob`, no broad `text`) + pre-presign
 *   candidate validation
 * - finding 4: sanitized-at-rest note bodies (hostile markup)
 * - finding 9: T-7/T-1 classified by calendar days in the event timezone
 * - finding 11: mention idempotency keyed on the persisted note id
 */

import { describe, expect, it } from 'vitest';
import {
  PROJECT_ATTACHMENT_MAX_BYTES,
  PROJECT_ATTACHMENT_MAX_PER_TASK,
  PROJECT_ATTACHMENT_UPLOADTHING_ROUTES,
  calendarDaysBetween,
  classifyProjectTaskReminder,
  isAllowedAttachmentContentType,
  parseNoteBody,
  projectTaskMentionIdempotencyKey,
  renderNoteMarkdownLite,
  sanitizeNoteBody,
  validateUploadCandidateFiles,
} from '@/lib/project-collab-core';

describe('upload route declaration (finding 1)', () => {
  it('declares no blob (any-MIME) route and no broad text route', () => {
    const keys = Object.keys(PROJECT_ATTACHMENT_UPLOADTHING_ROUTES);
    expect(keys).not.toContain('blob');
    expect(keys).not.toContain('text');
    expect(keys).not.toContain('video');
    expect(keys).not.toContain('audio');
  });

  it('every declared route maps onto the attachment MIME allowlist', () => {
    for (const key of Object.keys(PROJECT_ATTACHMENT_UPLOADTHING_ROUTES)) {
      const representative =
        key === 'image' ? 'image/png' : key === 'pdf' ? 'application/pdf' : key;
      expect(isAllowedAttachmentContentType(representative)).toBe(true);
    }
  });

  it('never declares text/html or executable types', () => {
    const keys = Object.keys(PROJECT_ATTACHMENT_UPLOADTHING_ROUTES);
    expect(keys).not.toContain('text/html');
    expect(keys).not.toContain('application/x-msdownload');
    expect(isAllowedAttachmentContentType('text/html')).toBe(false);
    expect(isAllowedAttachmentContentType('application/x-msdownload')).toBe(false);
  });

  it('declares exact image MIME keys — no `image` category (round 2 finding)', () => {
    const keys = Object.keys(PROJECT_ATTACHMENT_UPLOADTHING_ROUTES);
    // The `image` category expands to UploadThing's literal `image/*` accept
    // pattern, which still admits `image/svg+xml` (active content / XSS).
    expect(keys).not.toContain('image');
    expect(keys).toEqual(
      expect.arrayContaining(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
    );
  });

  it('rejects image/svg+xml everywhere the allowlist is consulted (round 2 finding)', () => {
    expect(isAllowedAttachmentContentType('image/svg+xml')).toBe(false);
    expect(isAllowedAttachmentContentType('IMAGE/SVG+XML')).toBe(false);
    const svgCandidate = validateUploadCandidateFiles(
      [{ name: 'logo.svg', size: 100, type: 'image/svg+xml' }],
      0
    );
    expect(svgCandidate.ok).toBe(false);
    // A prefix/category match would have wrongly accepted this.
    expect(isAllowedAttachmentContentType('image/anything-else')).toBe(false);
  });

  it('accepts every declared exact image MIME type', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
      expect(isAllowedAttachmentContentType(type)).toBe(true);
    }
  });
});

describe('pre-presign candidate validation (finding 1)', () => {
  const pdf = { name: 'plan.pdf', size: 1024, type: 'application/pdf' };

  it('accepts allowed types within size and cap', () => {
    expect(validateUploadCandidateFiles([pdf], 0).ok).toBe(true);
    expect(
      validateUploadCandidateFiles(
        [{ name: 'shot.png', size: 2048, type: 'image/png' }],
        5
      ).ok
    ).toBe(true);
  });

  it('rejects disallowed MIME types before any presign', () => {
    const html = validateUploadCandidateFiles(
      [{ name: 'evil.html', size: 10, type: 'text/html' }],
      0
    );
    expect(html.ok).toBe(false);
    const exe = validateUploadCandidateFiles(
      [{ name: 'evil.exe', size: 10, type: 'application/x-msdownload' }],
      0
    );
    expect(exe.ok).toBe(false);
    const missing = validateUploadCandidateFiles(
      [{ name: 'mystery', size: 10, type: '' }],
      0
    );
    expect(missing.ok).toBe(false);
  });

  it('rejects oversized and empty files', () => {
    expect(
      validateUploadCandidateFiles(
        [{ ...pdf, size: PROJECT_ATTACHMENT_MAX_BYTES + 1 }],
        0
      ).ok
    ).toBe(false);
    expect(validateUploadCandidateFiles([{ ...pdf, size: 0 }], 0).ok).toBe(false);
  });

  it('rejects batches that would exceed the per-task cap', () => {
    const atCap = validateUploadCandidateFiles(
      [pdf],
      PROJECT_ATTACHMENT_MAX_PER_TASK
    );
    expect(atCap.ok).toBe(false);
    const wouldOverflow = validateUploadCandidateFiles(
      [pdf, pdf],
      PROJECT_ATTACHMENT_MAX_PER_TASK - 1
    );
    expect(wouldOverflow.ok).toBe(false);
  });
});

describe('sanitized-at-rest note bodies (finding 4)', () => {
  it('strips script tags entirely', () => {
    const out = sanitizeNoteBody('hello <script>alert(1)</script> world');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('</script>');
    expect(out).toContain('hello');
    expect(out).toContain('world');
  });

  it('strips event-handler markup like <img onerror>', () => {
    const out = sanitizeNoteBody('x <img src=x onerror=alert(1)> y');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('onerror');
  });

  it('does not let split tags reassemble into markup', () => {
    const out = sanitizeNoteBody('<scr<b></b>ipt>alert(1)</scr<b></b>ipt>');
    expect(out.toLowerCase()).not.toContain('<script');
    expect(out).not.toMatch(/<\/?[a-z][^<>]*>/i);
  });

  it('neutralizes unterminated tag fragments', () => {
    const out = sanitizeNoteBody('<script src=https://evil.example/x.js');
    expect(out).not.toContain('<script');
  });

  it('removes HTML comments and control characters', () => {
    expect(sanitizeNoteBody('a <!-- sneak --> b')).toBe('a  b');
    expect(sanitizeNoteBody('a\u0000b\u0007c')).toBe('abc');
  });

  it('preserves innocent text with < and > comparisons', () => {
    expect(sanitizeNoteBody('cost a < b and 5<6 stays')).toBe(
      'cost a < b and 5<6 stays'
    );
  });

  it('parseNoteBody persists the sanitized value', () => {
    const parsed = parseNoteBody('note <script>alert(1)</script> body');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).not.toContain('<script');
    }
  });

  it('rejects notes that are empty after sanitization', () => {
    expect(parseNoteBody('<b><i></i></b>').ok).toBe(false);
  });

  it('renderer never emits an anchor for javascript: markdown links', () => {
    const html = renderNoteMarkdownLite('[click](javascript:alert(1))');
    expect(html).not.toContain('<a ');
  });
});

describe('event-timezone reminder windows (finding 9)', () => {
  // 13:00 UTC cron (the real schedule). Kiritimati is UTC+14 — the review's
  // worst case: local calendar day is already "tomorrow" vs UTC.
  const now = new Date('2026-08-02T13:00:00Z'); // local Kiritimati: Aug 3, 03:00
  const tz = 'Pacific/Kiritimati';

  it('computes calendar-day distance in the event timezone', () => {
    // Aug 4, 23:00 local — one local calendar day after local "today" (Aug 3).
    expect(calendarDaysBetween(now, new Date('2026-08-04T09:00:00Z'), tz)).toBe(1);
    // Same instant pair in UTC is 2 calendar days apart.
    expect(calendarDaysBetween(now, new Date('2026-08-04T09:00:00Z'), 'UTC')).toBe(2);
  });

  it('classifies T-1 by local calendar day, not elapsed UTC hours', () => {
    // Due Aug 4 23:00 local (Aug 4 09:00Z = 44h away): elapsed-hours logic
    // said null; local-calendar logic says due tomorrow.
    expect(
      classifyProjectTaskReminder(new Date('2026-08-04T09:00:00Z'), null, now, tz)
    ).toBe('t1');
  });

  it('classifies T-7 by local calendar day', () => {
    // Due Aug 10 23:00 local (Aug 10 09:00Z = 7d20h away): elapsed-hours
    // logic starved this task (null); local-calendar logic says T-7.
    expect(
      classifyProjectTaskReminder(new Date('2026-08-10T09:00:00Z'), null, now, tz)
    ).toBe('t7');
  });

  it('still reports overdue when past due regardless of timezone', () => {
    expect(
      classifyProjectTaskReminder(new Date('2026-08-02T12:00:00Z'), null, now, tz)
    ).toBe('overdue');
  });

  it('falls back safely on an invalid timezone string', () => {
    expect(() =>
      classifyProjectTaskReminder(
        new Date('2026-08-03T10:00:00Z'),
        null,
        now,
        'Not/AZone'
      )
    ).not.toThrow();
  });

  it('keeps legacy elapsed-hours behavior when no timezone is provided', () => {
    expect(
      classifyProjectTaskReminder(new Date('2026-08-03T12:00:00Z'), null, now)
    ).toBe('t1');
  });

  it('round 2: a due-TODAY task (0 calendar days away) is never labeled "due tomorrow"', () => {
    // now = Aug2 13:00Z = Aug3 03:00 local (Kiritimati). Due Aug3 20:00 local
    // (Aug3 06:00Z) is still LATER today locally — 0 calendar days away, due
    // instant not yet reached. The old `days <= 1` mislabeled this 't1'.
    const dueLaterToday = new Date('2026-08-03T06:00:00Z');
    expect(classifyProjectTaskReminder(dueLaterToday, null, now, tz)).toBeNull();
  });

  it('round 2: a due date on an earlier calendar day is overdue via days<0 (no instant fallback)', () => {
    // now = Aug2 13:00Z = Aug3 03:00 local (Kiritimati). dueEarlierToday's
    // own UTC calendar date (round-3 fix: read directly off dueAt, never
    // re-derived through timeZone) is Aug 2 — one full local calendar day
    // behind "today" (Aug 3), i.e. `days === -1`. There is no same-day/
    // instant fallback in the current implementation (round 5 removed it);
    // this is overdue purely because its calendar day has already fully
    // elapsed, matching the `days < 0` rule.
    const dueEarlierToday = new Date('2026-08-02T11:00:00Z');
    expect(classifyProjectTaskReminder(dueEarlierToday, null, now, tz)).toBe(
      'overdue'
    );
  });

  it('round 2: a due date whose calendar day has fully elapsed is overdue', () => {
    // Due Aug1 (yesterday's local calendar day, well before "now").
    const dueYesterday = new Date('2026-08-01T20:00:00Z');
    expect(classifyProjectTaskReminder(dueYesterday, null, now, tz)).toBe(
      'overdue'
    );
  });
});

describe('round 3: date-only due dates are a LOGICAL calendar date, not a re-derived instant (regression, both directions)', () => {
  // A date-only picker value like "2026-08-04" is parsed as midnight UTC
  // (project-task-forms.ts) — the UTC year/month/day IS the calendar date a
  // human typed in. The round-2 fix converted `dueAt` through the event
  // timezone to find its "calendar day," which is correct for genuine
  // instants but WRONG for a date-only value: converting a midnight-UTC
  // instant into any timezone WEST of UTC rolls it back to the previous
  // calendar day. Fixed reference dates only — no reliance on "today" — so
  // this can't quietly pass by accident in either direction.
  const dueDateOnly = new Date('2026-08-04T00:00:00.000Z'); // authored as "2026-08-04"

  it('WEST of UTC (America/New_York, UTC-4 in August): due tomorrow is still Aug 4, not misread as Aug 3', () => {
    // now = Aug 3, 13:00 UTC = Aug 3, 09:00 local (EDT) — local calendar day
    // is Aug 3, one day before the due date. Before this fix, converting the
    // midnight-UTC due instant into America/New_York read it as local
    // "Aug 3, 20:00" (the previous calendar day), so this task was silently
    // read as due TODAY — either producing no reminder at all (due instant
    // not yet reached) or firing a day early, depending on `now`.
    const now = new Date('2026-08-03T13:00:00Z');
    expect(
      classifyProjectTaskReminder(dueDateOnly, null, now, 'America/New_York')
    ).toBe('t1');
  });

  it('WEST of UTC (America/New_York): the due calendar day itself is same-day (null), never overdue a day early', () => {
    // now = Aug 4, 13:00 UTC = Aug 4, 09:00 local (EDT) — SAME local calendar
    // day as the due date (days === 0). Proves the due date's calendar day
    // landed on Aug 4 as authored, not Aug 3 (which would have made this
    // `days === 1`/'t1' instead).
    //
    // #972 round 5 review, MEDIUM finding: this case USED TO assert
    // 'overdue' here, via the now-removed `days === 0` instant fallback
    // (dueAt's artificial midnight-UTC instant had already passed `now` by
    // 13:00). That was the exact reported inconsistency — the identical
    // wall-clock due date reported "overdue" at 9am America/New_York but
    // NOT YET overdue at 3am Pacific/Kiritimati (see the round-2 fixtures
    // above), purely because of where midnight-UTC happens to fall in each
    // timezone. Pure date-only semantics say a same-day-due task is not yet
    // reminder-worthy at all: `null`, not 'overdue' and not 't1'. Only
    // `days < 0` (calendar day fully elapsed) is overdue now — see the
    // fixed-date UTC-14/UTC-5 coverage below for the corrected behavior in
    // both directions.
    const now = new Date('2026-08-04T13:00:00Z');
    expect(
      classifyProjectTaskReminder(dueDateOnly, null, now, 'America/New_York')
    ).toBeNull();
  });

  it('EAST of UTC (Pacific/Kiritimati, UTC+14): due tomorrow is still Aug 4 (no regression in the direction round 2 already covered)', () => {
    // now = Aug 2, 13:00 UTC = Aug 3, 03:00 local Kiritimati (same fixture
    // the round-2 cases above use) — proves the fix that treats `dueAt` as a
    // fixed logical date does not flip the already-correct east-of-UTC
    // behavior.
    const now = new Date('2026-08-02T13:00:00Z');
    expect(
      classifyProjectTaskReminder(dueDateOnly, null, now, 'Pacific/Kiritimati')
    ).toBe('t1');
  });
});

describe('round 5: same-day due dates are consistently null, never overdue, in either direction (MEDIUM finding)', () => {
  // #972 round 5 review: the removed `days === 0` special case fell back to
  // an instant comparison (dueAt.getTime() < now.getTime()), which made the
  // SAME wall-clock due date "overdue" in a timezone west of UTC but not
  // yet overdue in a timezone east of UTC, purely as an artifact of where
  // midnight-UTC lands locally. These fixed-date cases pin the corrected,
  // consistent behavior directly: due-today is always `null` (not yet
  // reminder-worthy), and `overdue` begins only once the due calendar day
  // has fully elapsed (`days < 0`) — in both an east-of-UTC (UTC+14) and a
  // west-of-UTC (UTC-5, genuine EST — not EDT — so the offset is exactly
  // -5) event timezone.

  it('due-TODAY in a UTC+14 event (Pacific/Kiritimati) is null, not overdue', () => {
    // now = Aug 3, 11:00 UTC = Aug 4, 01:00 local Kiritimati (UTC+14) —
    // local calendar day is Aug 4, matching the due date's own UTC Y/M/D.
    const dueToday = new Date('2026-08-04T00:00:00.000Z'); // authored "2026-08-04"
    const now = new Date('2026-08-03T11:00:00Z');
    expect(
      classifyProjectTaskReminder(dueToday, null, now, 'Pacific/Kiritimati')
    ).toBeNull();
  });

  it('due-YESTERDAY in a UTC+14 event (Pacific/Kiritimati) is overdue', () => {
    // Same `now` as above (local calendar day Aug 4); due date's own UTC
    // Y/M/D is Aug 3 — one full calendar day behind local "today".
    const dueYesterday = new Date('2026-08-03T00:00:00.000Z'); // authored "2026-08-03"
    const now = new Date('2026-08-03T11:00:00Z');
    expect(
      classifyProjectTaskReminder(dueYesterday, null, now, 'Pacific/Kiritimati')
    ).toBe('overdue');
  });

  it('due-TODAY in a UTC-5 event (America/New_York, genuine EST — January, no DST) is null, not overdue', () => {
    // now = Jan 15, 18:00 UTC = Jan 15, 13:00 local EST (UTC-5, winter — no
    // DST ambiguity) — local calendar day is Jan 15, matching the due
    // date's own UTC Y/M/D.
    const dueToday = new Date('2026-01-15T00:00:00.000Z'); // authored "2026-01-15"
    const now = new Date('2026-01-15T18:00:00Z');
    expect(
      classifyProjectTaskReminder(dueToday, null, now, 'America/New_York')
    ).toBeNull();
  });

  it('due-YESTERDAY in a UTC-5 event (America/New_York, genuine EST) is overdue', () => {
    // Same `now` as above (local calendar day Jan 15); due date's own UTC
    // Y/M/D is Jan 14 — one full calendar day behind local "today".
    const dueYesterday = new Date('2026-01-14T00:00:00.000Z'); // authored "2026-01-14"
    const now = new Date('2026-01-15T18:00:00Z');
    expect(
      classifyProjectTaskReminder(dueYesterday, null, now, 'America/New_York')
    ).toBe('overdue');
  });
});

describe('mention idempotency key (finding 11)', () => {
  it('distinguishes two notes with identical excerpt prefixes', () => {
    const a = projectTaskMentionIdempotencyKey('task_1', 'user_1', 'note_a');
    const b = projectTaskMentionIdempotencyKey('task_1', 'user_1', 'note_b');
    expect(a).not.toBe(b);
  });

  it('is stable for the same persisted note', () => {
    expect(projectTaskMentionIdempotencyKey('task_1', 'user_1', 'note_a')).toBe(
      projectTaskMentionIdempotencyKey('task_1', 'user_1', 'note_a')
    );
  });
});
