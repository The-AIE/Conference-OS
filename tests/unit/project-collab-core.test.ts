/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildMemberByClerkId,
  classifyProjectTaskReminder,
  computeTaskDrawerKey,
  CONFIRM_GATE_IDLE,
  extractUploadRejectionMessage,
  isAllowedAttachmentContentType,
  isAllowedUploadThingUrl,
  maySendProjectReminder,
  mergeTaskActivityTrail,
  nextCollabErrorState,
  parseAttachmentMeta,
  parseNoteBody,
  shouldCloseDrawerOnEscape,
  requestConfirmation,
  resolveConfirmation,
  resolveMemberDisplay,
} from '@/lib/project-collab-core';
import { resolveMentionedClerkIds } from '@/lib/support/case-notifications-core';

describe('project-collab-core', () => {
  describe('attachment validation', () => {
    it('accepts common document and image types', () => {
      expect(isAllowedAttachmentContentType('image/png')).toBe(true);
      expect(isAllowedAttachmentContentType('application/pdf')).toBe(true);
      expect(isAllowedAttachmentContentType('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(true);
      expect(isAllowedAttachmentContentType('application/x-msdownload')).toBe(false);
    });

    it('only accepts UploadThing https hosts', () => {
      expect(isAllowedUploadThingUrl('https://utfs.io/f/abc')).toBe(true);
      expect(isAllowedUploadThingUrl('https://evil.com/f/abc')).toBe(false);
      expect(isAllowedUploadThingUrl('http://utfs.io/f/abc')).toBe(false);
    });

    it('parseAttachmentMeta rejects bad payloads', () => {
      const bad = parseAttachmentMeta({
        filename: 'x.exe',
        contentType: 'application/x-msdownload',
        url: 'https://utfs.io/f/1',
        sizeBytes: 10,
      });
      expect(bad.ok).toBe(false);

      const good = parseAttachmentMeta({
        filename: 'plan.pdf',
        contentType: 'application/pdf',
        url: 'https://utfs.io/f/1',
        sizeBytes: 1024,
      });
      expect(good.ok).toBe(true);
    });
  });

  describe('notes + mentions', () => {
    it('requires non-empty note body', () => {
      expect(parseNoteBody('   ').ok).toBe(false);
      expect(parseNoteBody('Looks good @user_abc').ok).toBe(true);
    });

    it('resolves mentions against ACTIVE members only', () => {
      const ids = resolveMentionedClerkIds('Hey @user_aaa and @team@example.com', [
        { userId: 'user_aaa', email: 'a@example.com' },
        { userId: 'user_bbb', email: 'team@example.com' },
        { userId: null, email: 'ghost@example.com' },
      ]);
      expect(ids.sort()).toEqual(['user_aaa', 'user_bbb'].sort());
    });
  });

  describe('reminder windows', () => {
    const now = new Date('2026-08-02T12:00:00.000Z');

    it('classifies t7 / t1 / overdue', () => {
      expect(
        classifyProjectTaskReminder(new Date('2026-08-09T12:00:00.000Z'), null, now)
      ).toBe('t7');
      expect(
        classifyProjectTaskReminder(new Date('2026-08-03T00:00:00.000Z'), null, now)
      ).toBe('t1');
      expect(
        classifyProjectTaskReminder(new Date('2026-08-01T12:00:00.000Z'), null, now)
      ).toBe('overdue');
      expect(
        classifyProjectTaskReminder(new Date('2026-08-01T12:00:00.000Z'), new Date(), now)
      ).toBe(null);
    });

    it('honors lastRemindedAt spacing', () => {
      expect(maySendProjectReminder('t1', null, now)).toBe(true);
      expect(
        maySendProjectReminder('t1', new Date('2026-08-02T06:00:00.000Z'), now)
      ).toBe(false);
      expect(
        maySendProjectReminder('overdue', new Date('2026-07-31T12:00:00.000Z'), now)
      ).toBe(true);
    });

    it('treats exact lastRemindedAt === now as reclaimable (#1755), not as already sent', () => {
      const t = now.getTime();
      // Two separate Date instances with the same getTime() — Prisma returns
      // a distinct object from the memoized `now` passed into the scan.
      const lastRemindedAt = new Date(t);
      const nowAgain = new Date(t);
      expect(lastRemindedAt).not.toBe(nowAgain);
      expect(maySendProjectReminder('t1', lastRemindedAt, nowAgain)).toBe(true);
      expect(maySendProjectReminder('t7', lastRemindedAt, nowAgain)).toBe(true);
      expect(maySendProjectReminder('overdue', lastRemindedAt, nowAgain)).toBe(
        true
      );

      const oneMsLater = new Date(t + 1);
      const oneMsEarlier = new Date(t - 1);
      for (const kind of ['t1', 't7', 'overdue'] as const) {
        expect(maySendProjectReminder(kind, lastRemindedAt, oneMsLater)).toBe(
          false
        );
        expect(maySendProjectReminder(kind, oneMsLater, nowAgain)).toBe(false);
        expect(maySendProjectReminder(kind, lastRemindedAt, oneMsEarlier)).toBe(
          false
        );
      }
    });
  });

  describe('activity trail merge', () => {
    it('merges notes and system events newest first', () => {
      const trail = mergeTaskActivityTrail(
        [
          {
            id: 'n1',
            createdAt: '2026-08-01T10:00:00.000Z',
            authorClerkId: 'u1',
            bodyMarkdown: 'note',
            mentionedClerkIds: [],
          },
        ],
        [
          {
            id: 'e1',
            createdAt: '2026-08-01T12:00:00.000Z',
            name: 'project.task.assigned',
            summary: 'Assigned',
          },
        ]
      );
      expect(trail[0].kind).toBe('system');
      expect(trail[1].kind).toBe('note');
    });
  });

  describe('attachment delete confirm gate (#972 round 8 review, HIGH finding)', () => {
    it('clicking the destructive control only records a pending target — it never yields a confirmed id', () => {
      const state = requestConfirmation('att_1');
      expect(state).toEqual({ pendingId: 'att_1' });
    });

    it('cancelling never produces a confirmed id, regardless of what was pending', () => {
      const state = requestConfirmation('att_1');
      const { confirmedId, next } = resolveConfirmation(state, false);
      expect(confirmedId).toBeNull();
      expect(next).toEqual(CONFIRM_GATE_IDLE);
    });

    it('confirming yields exactly the id that was requested, then resets to idle', () => {
      const state = requestConfirmation('att_1');
      const { confirmedId, next } = resolveConfirmation(state, true);
      expect(confirmedId).toBe('att_1');
      expect(next).toEqual(CONFIRM_GATE_IDLE);
    });

    it('confirming with nothing pending is a safe no-op (cannot delete without a request)', () => {
      const { confirmedId } = resolveConfirmation(CONFIRM_GATE_IDLE, true);
      expect(confirmedId).toBeNull();
    });
  });

  describe('upload rejection survives reload (#972 round 8 review, MEDIUM finding)', () => {
    it('extracts the rejection message from a failed serverData entry', () => {
      const message = extractUploadRejectionMessage([
        { serverData: { ok: false, error: 'File type not allowed' } },
      ]);
      expect(message).toBe('File type not allowed');
    });

    it('falls back to a generic message when the server omitted one', () => {
      const message = extractUploadRejectionMessage([{ serverData: { ok: false } }]);
      expect(message).toBe('Upload was rejected');
    });

    it('returns null when nothing was rejected', () => {
      expect(extractUploadRejectionMessage([{ serverData: { ok: true } }])).toBeNull();
      expect(extractUploadRejectionMessage(undefined)).toBeNull();
    });

    it('a rejection message set just before reload survives the reload (does not get clobbered)', () => {
      const pending = extractUploadRejectionMessage([
        { serverData: { ok: false, error: 'Upload was rejected' } },
      ]);
      // reload() itself succeeded (loadSuccess: true) — the OLD behavior
      // unconditionally set error to null here, wiping the rejection the
      // user just saw.
      expect(nextCollabErrorState(true, undefined, pending)).toBe('Upload was rejected');
    });

    it('a normal (non-rejection) reload still clears a stale prior error', () => {
      expect(nextCollabErrorState(true, undefined, null)).toBeNull();
    });

    it('a failed reload surfaces its own load error regardless of any pending message', () => {
      expect(nextCollabErrorState(false, 'Failed to load activity', 'Upload was rejected')).toBe(
        'Failed to load activity'
      );
    });
  });

  describe('note author identity resolution (#972 round 8 review, MEDIUM finding)', () => {
    const members = [
      { clerkUserId: 'user_1', email: 'alice@example.com', role: 'ADMIN' },
      { clerkUserId: 'user_2', email: 'bob@example.com', role: 'MEMBER' },
    ];

    it('resolves a known author clerk id to the same display (email) the assignee UI uses', () => {
      const memberByClerkId = buildMemberByClerkId(members);
      expect(resolveMemberDisplay('user_1', memberByClerkId)).toBe('alice@example.com');
      expect(resolveMemberDisplay('user_2', memberByClerkId)).toBe('bob@example.com');
    });

    it('returns null for an author no longer in the member list', () => {
      const memberByClerkId = buildMemberByClerkId(members);
      expect(resolveMemberDisplay('user_gone', memberByClerkId)).toBeNull();
    });
  });

  describe('TaskDrawer remount key (#972 round 10 review, MEDIUM finding)', () => {
    // No @testing-library/react in this codebase's test infra, so the
    // React-remount behavior itself (TaskCollabPanel's state resetting on
    // task switch) can only be verified by code inspection — see the round
    // 10 report. This covers the pure decision `computeTaskDrawerKey` makes,
    // which is what actually drives that remount via TaskDrawer's `key` prop.
    it('gives two different existing tasks two different keys', () => {
      expect(computeTaskDrawerKey('task_a', null)).not.toBe(
        computeTaskDrawerKey('task_b', null)
      );
    });

    it('gives the same task the same key across re-renders', () => {
      expect(computeTaskDrawerKey('task_a', null)).toBe(computeTaskDrawerKey('task_a', null));
    });

    it('gives an existing task and the "create new" state different keys', () => {
      expect(computeTaskDrawerKey('task_a', null)).not.toBe(
        computeTaskDrawerKey(null, 'TODO')
      );
    });

    it('gives two different "create new" statuses different keys', () => {
      expect(computeTaskDrawerKey(null, 'TODO')).not.toBe(computeTaskDrawerKey(null, 'DONE'));
    });
  });

  describe('TaskDrawer Escape handling (#972 round 11 review, HIGH finding)', () => {
    // Radix's Dialog primitive (used by the attachment ConfirmDialog nested
    // inside TaskDrawer) calls preventDefault() on the Escape KeyboardEvent
    // when its own overlay dismisses. Before this fix, the drawer's
    // document-level Escape listener didn't check that and closed the whole
    // form underneath the dialog the user only meant to cancel, discarding
    // unsaved edits. No @testing-library/react in this codebase, so this
    // covers the pure decision the real DOM listener delegates to.
    it('closes the drawer on a plain Escape press', () => {
      expect(shouldCloseDrawerOnEscape({ key: 'Escape', defaultPrevented: false })).toBe(true);
    });

    it('does NOT close the drawer when a nested dialog already consumed Escape', () => {
      expect(shouldCloseDrawerOnEscape({ key: 'Escape', defaultPrevented: true })).toBe(false);
    });

    it('ignores every other key regardless of defaultPrevented', () => {
      expect(shouldCloseDrawerOnEscape({ key: 'Enter', defaultPrevented: false })).toBe(false);
      expect(shouldCloseDrawerOnEscape({ key: 'a', defaultPrevented: true })).toBe(false);
    });
  });
});
