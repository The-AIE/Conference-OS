/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Cross-vendor review fixes for #972 (PR #1025) — server-action coverage:
 * - finding 3: collaboration actions use event-scoped authorization
 *   (tasks:view to list, tasks:manage to mutate), not site-global admin
 * - finding 2: attachment removal also deletes the provider file by key
 * - finding 7: task activity is filtered by taskId in the database query
 * - finding 11/12: mentions carry the persisted note id; the action reports
 *   success once the note row exists even if bookkeeping hiccups
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventMemberAction: vi.fn(),
  hasDemoPreviewViewAccess: vi.fn(),
  listEventMembers: vi.fn(),
  eventFindUnique: vi.fn(),
  taskFindFirst: vi.fn(),
  noteCreate: vi.fn(),
  noteFindMany: vi.fn(),
  attachmentFindFirst: vi.fn(),
  attachmentFindMany: vi.fn(),
  attachmentDelete: vi.fn(),
  domainEventFindMany: vi.fn(),
  recordActivity: vi.fn(),
  notifyTaskMentions: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    projectTask: { findFirst: mocks.taskFindFirst },
    projectTaskNote: { create: mocks.noteCreate, findMany: mocks.noteFindMany },
    projectTaskAttachment: {
      findFirst: mocks.attachmentFindFirst,
      findMany: mocks.attachmentFindMany,
      delete: mocks.attachmentDelete,
    },
    domainEvent: { findMany: mocks.domainEventFindMany },
  },
}));

vi.mock('@/lib/event-member', () => ({
  requireEventMemberAction: mocks.requireEventMemberAction,
  hasDemoPreviewViewAccess: mocks.hasDemoPreviewViewAccess,
  listEventMembers: mocks.listEventMembers,
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));

vi.mock('@/lib/project-task-notifications', () => ({
  notifyTaskMentions: mocks.notifyTaskMentions,
}));

vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  addTaskNoteAction,
  deleteTaskAttachmentAction,
  listTaskCollabAction,
} from '../../src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions';

const MEMBER_ACCESS = {
  kind: 'member' as const,
  clerkUserId: 'user_member1',
  eventMemberRole: 'ADMIN' as const,
  memberId: 'em_1',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event_1',
    slug: 'acme-2027',
    name: 'Acme 2027',
  });
  mocks.requireEventMemberAction.mockResolvedValue(MEMBER_ACCESS);
  // Default: not a demo-preview visitor. Individual tests override this to
  // exercise the demo-mode read-access path (round 10 review, MEDIUM finding).
  mocks.hasDemoPreviewViewAccess.mockResolvedValue(false);
  mocks.taskFindFirst.mockResolvedValue({
    id: 'task_1',
    title: 'Book AV vendor',
    projectId: 'project_1',
    project: { name: 'Launch' },
  });
  mocks.listEventMembers.mockResolvedValue([
    { userId: 'user_member1', email: 'm1@example.com' },
    { userId: 'user_member2', email: 'm2@example.com' },
  ]);
  mocks.noteCreate.mockResolvedValue({ id: 'note_1' });
  mocks.noteFindMany.mockResolvedValue([]);
  mocks.attachmentFindMany.mockResolvedValue([]);
  mocks.domainEventFindMany.mockResolvedValue([]);
  mocks.recordActivity.mockResolvedValue({ ok: true, id: 'act_1', created: true });
  mocks.notifyTaskMentions.mockResolvedValue(undefined);
  mocks.deleteUploadThingFiles.mockResolvedValue({
    attempted: 1,
    deleted: true,
    orphanedKeys: [],
  });
  mocks.attachmentFindFirst.mockResolvedValue({
    id: 'att_1',
    filename: 'plan.pdf',
    fileKey: 'ut_key_123',
    taskId: 'task_1',
    task: { projectId: 'project_1', title: 'Book AV vendor' },
  });
  mocks.attachmentDelete.mockResolvedValue({ id: 'att_1' });
});

describe('event-scoped authorization (finding 3)', () => {
  it('addTaskNoteAction requires tasks:manage on the resolved event', async () => {
    const result = await addTaskNoteAction('acme-2027', 'event_1', 'task_1', 'hello');
    expect(result.success).toBe(true);
    expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
      'event_1',
      'tasks:manage'
    );
    // The acting user is the event member — no site-global admin identity.
    expect(mocks.noteCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ authorClerkId: 'user_member1' }),
      })
    );
  });

  it('addTaskNoteAction denies a caller without event membership', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);
    const result = await addTaskNoteAction('acme-2027', 'event_1', 'task_1', 'hello');
    expect(result.success).toBe(false);
    expect(mocks.noteCreate).not.toHaveBeenCalled();
  });

  it('listTaskCollabAction requires tasks:view and denies non-members', async () => {
    const ok = await listTaskCollabAction('acme-2027', 'event_1', 'task_1');
    expect(ok.success).toBe(true);
    expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
      'event_1',
      'tasks:view'
    );

    mocks.requireEventMemberAction.mockResolvedValue(null);
    const denied = await listTaskCollabAction('acme-2027', 'event_1', 'task_1');
    expect(denied.success).toBe(false);
  });

  it('deleteTaskAttachmentAction requires tasks:manage and denies non-members', async () => {
    const ok = await deleteTaskAttachmentAction('acme-2027', 'event_1', 'att_1');
    expect(ok.success).toBe(true);
    expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
      'event_1',
      'tasks:manage'
    );

    mocks.requireEventMemberAction.mockResolvedValue(null);
    const denied = await deleteTaskAttachmentAction('acme-2027', 'event_1', 'att_1');
    expect(denied.success).toBe(false);
  });
});

describe('demo-preview read access to listTaskCollabAction (#972 round 10 review, MEDIUM finding)', () => {
  // Before the fix: every demo task showed "Not authorized" instead of the
  // collaboration panel, because listTaskCollabAction only ever checked
  // requireEventMemberAction — a demo-preview visitor has no EventMember row
  // and no Clerk identity, so that always returned null. The page itself
  // (requireEventScopedPageAccess) already grants `{mode:"demo",
  // readOnly:true}` using the SAME demoMode+session-cookie signal
  // `hasDemoPreviewViewAccess` re-checks here — this closes the gap between
  // what the page decided and what the action underneath it allowed.
  it('grants read access when there is no EventMember but the visitor has an active demo-preview session', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);
    mocks.hasDemoPreviewViewAccess.mockResolvedValue(true);

    const result = await listTaskCollabAction('acme-2027', 'event_1', 'task_1');

    expect(result.success).toBe(true);
    expect(mocks.hasDemoPreviewViewAccess).toHaveBeenCalledWith('event_1');
  });

  it('still denies when there is no EventMember AND no active demo-preview session', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);
    mocks.hasDemoPreviewViewAccess.mockResolvedValue(false);

    const result = await listTaskCollabAction('acme-2027', 'event_1', 'task_1');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Not authorized for this event');
  });

  it('does not even check demo access when a real EventMember already grants tasks:view (no widened surface for real members)', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(MEMBER_ACCESS);

    const result = await listTaskCollabAction('acme-2027', 'event_1', 'task_1');

    expect(result.success).toBe(true);
    expect(mocks.hasDemoPreviewViewAccess).not.toHaveBeenCalled();
  });

  it('demo-preview access is VIEW-only — mutating actions (addTaskNoteAction) are unaffected and still denied', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);
    mocks.hasDemoPreviewViewAccess.mockResolvedValue(true);

    const result = await addTaskNoteAction('acme-2027', 'event_1', 'task_1', 'hello');

    expect(result.success).toBe(false);
    expect(mocks.noteCreate).not.toHaveBeenCalled();
  });
});

describe('provider file cleanup on removal (finding 2)', () => {
  it('deletes the UploadThing file by its stored key after the row delete', async () => {
    const result = await deleteTaskAttachmentAction('acme-2027', 'event_1', 'att_1');
    expect(result.success).toBe(true);
    expect(mocks.attachmentDelete).toHaveBeenCalledWith({ where: { id: 'att_1' } });
    expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['ut_key_123']);
  });

  it('passes through null keys for legacy rows (cleanup skips them)', async () => {
    mocks.attachmentFindFirst.mockResolvedValue({
      id: 'att_legacy',
      filename: 'old.pdf',
      fileKey: null,
      taskId: 'task_1',
      task: { projectId: 'project_1', title: 'Book AV vendor' },
    });
    const result = await deleteTaskAttachmentAction('acme-2027', 'event_1', 'att_legacy');
    expect(result.success).toBe(true);
    expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith([null]);
  });

  it('round 3: logs (not silently discards) a lost attachment-removed activity record so it is diagnosable', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.recordActivity.mockRejectedValue(new Error('activity outage'));
    const result = await deleteTaskAttachmentAction('acme-2027', 'event_1', 'att_1');
    expect(result.success).toBe(true);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(errorSpy.mock.calls[0][0]))).toMatchObject({ code: 'UNKNOWN', context: { name: 'Error' } });
    expect(JSON.parse(String(errorSpy.mock.calls[0][0]))).toMatchObject({ message: 'Task attachment-removed activity record lost (attachment already deleted, no retry queue exists):' });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toMatch(/att_1|activity outage/);
    errorSpy.mockRestore();
  });
});

describe('task activity filtered in the database (finding 7)', () => {
  it('scopes the DomainEvent query to this task via payload filters', async () => {
    await listTaskCollabAction('acme-2027', 'event_1', 'task_1');
    expect(mocks.domainEventFindMany).toHaveBeenCalledTimes(1);
    const args = mocks.domainEventFindMany.mock.calls[0][0] as {
      where: { OR: unknown };
      take: number;
    };
    expect(args.where.OR).toEqual([
      { payload: { path: ['subjectId'], equals: 'task_1' } },
      { payload: { path: ['taskId'], equals: 'task_1' } },
    ]);
    expect(args.take).toBe(40);
  });

  it('round 2: caps the notes page instead of returning every note unbounded', async () => {
    await listTaskCollabAction('acme-2027', 'event_1', 'task_1');
    expect(mocks.noteFindMany).toHaveBeenCalledTimes(1);
    const args = mocks.noteFindMany.mock.calls[0][0] as { take: number };
    expect(args.take).toBe(40);
  });
});

describe('note persistence + bookkeeping (findings 11–12)', () => {
  it('hands the persisted note id to mention fan-out (idempotency anchor)', async () => {
    await addTaskNoteAction(
      'acme-2027',
      'event_1',
      'task_1',
      'ping @m2@example.com'
    );
    expect(mocks.notifyTaskMentions).toHaveBeenCalledWith(
      expect.objectContaining({ noteId: 'note_1' })
    );
  });

  it('records activity with a note-id idempotency key', async () => {
    await addTaskNoteAction('acme-2027', 'event_1', 'task_1', 'hello');
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: 'project-task-note-added-note_1',
      })
    );
  });

  it('still reports success when activity/mention bookkeeping fails after persistence', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
    mocks.recordActivity.mockRejectedValue(new Error('activity outage'));
    mocks.notifyTaskMentions.mockRejectedValue(new Error('mail outage'));
    const result = await addTaskNoteAction(
      'acme-2027',
      'event_1',
      'task_1',
      'ping @m2@example.com'
    );
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe('note_1');
    expect(errorSpy).toHaveBeenCalledTimes(2);
    expect(errorSpy.mock.calls.map(([line]) => JSON.parse(String(line)).message)).toEqual([
      'Task note activity record lost (note already saved, no retry queue exists):',
      'Task note mention fan-out failed (note already saved):',
    ]);
    for (const [line] of errorSpy.mock.calls) {
      const entry = JSON.parse(String(line));
      expect(entry.code).toBe('UNKNOWN'); expect(entry.context).toEqual({ name: 'Error' }); expect(entry.err).toBeUndefined();
    }
    expect(JSON.stringify(errorSpy.mock.calls)).not.toMatch(/note_1|event_1|activity outage|mail outage|m2@example/);
    } finally { errorSpy.mockRestore(); }
  });

  it('persists the sanitized note body (finding 4 at the boundary)', async () => {
    await addTaskNoteAction(
      'acme-2027',
      'event_1',
      'task_1',
      'hi <script>alert(1)</script> there'
    );
    const created = mocks.noteCreate.mock.calls[0][0] as {
      data: { bodyMarkdown: string };
    };
    expect(created.data.bodyMarkdown).not.toContain('<script');
  });

  it('round 2: logs (not silently discards) a lost activity record so it is diagnosable', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.recordActivity.mockRejectedValue(new Error('activity outage'));
    const result = await addTaskNoteAction('acme-2027', 'event_1', 'task_1', 'hello');
    expect(result.success).toBe(true);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(errorSpy.mock.calls[0][0]))).toMatchObject({ code: 'UNKNOWN', context: { name: 'Error' } });
    expect(JSON.parse(String(errorSpy.mock.calls[0][0]))).toMatchObject({ message: 'Task note activity record lost (note already saved, no retry queue exists):' });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toMatch(/note_1|activity outage/);
    errorSpy.mockRestore();
  });

  it('round 2: a revalidatePath throw after persistence never turns a saved note into a reported failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.revalidatePath.mockImplementationOnce(() => {
      throw new Error('revalidate boom');
    });
    const result = await addTaskNoteAction('acme-2027', 'event_1', 'task_1', 'hello');
    expect(result).toEqual({ success: true, data: { id: 'note_1' } });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(errorSpy.mock.calls[0][0]))).toMatchObject({ code: 'UNKNOWN', context: { name: 'Error' } });
    expect(JSON.parse(String(errorSpy.mock.calls[0][0]))).toMatchObject({ message: 'refreshBoard (revalidatePath) failed after note persisted:' });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toMatch(/note_1|revalidate boom/);
    errorSpy.mockRestore();
  });
});
