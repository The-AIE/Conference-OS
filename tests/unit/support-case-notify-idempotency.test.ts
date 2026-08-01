/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// #924 (retro-review finding): mention-notification idempotency was keyed
// too coarse (case+recipient only), so a second @mention of the same
// person in a *different* note on the same case would be silently deduped
// by Resend's idempotency window and never actually send an email. This
// exercises the real call site (`addSupportCaseNoteAction`) end-to-end,
// mocking prisma/resend at the same boundary the app hits — proving two
// distinct notes on the same case now produce two distinct idempotency
// keys reaching `sendEmail`, not just that the helper *can* accept one.

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(async () => 'user_author'),
  eventFindUnique: vi.fn(),
  supportCaseFindFirst: vi.fn(),
  eventMemberFindMany: vi.fn(),
  eventMemberFindFirst: vi.fn(),
  supportQueueFindFirst: vi.fn(),
  supportCaseNoteCreate: vi.fn(),
  sendEmail: vi.fn(),
  isResendConfigured: vi.fn(() => true),
  revalidatePath: vi.fn(),
  publicAppUrl: vi.fn((path: string) => `https://app.example${path}`),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    supportCase: { findFirst: mocks.supportCaseFindFirst },
    eventMember: {
      findMany: mocks.eventMemberFindMany,
      findFirst: mocks.eventMemberFindFirst,
    },
    supportQueue: { findFirst: mocks.supportQueueFindFirst },
    supportCaseNote: { create: mocks.supportCaseNoteCreate },
  },
}));
vi.mock('@/lib/resend', () => ({
  isResendConfigured: () => mocks.isResendConfigured(),
  sendEmail: (...args: unknown[]) => mocks.sendEmail(...args),
}));
vi.mock('@/lib/public-app-url', () => ({
  publicAppUrl: (path: string) => mocks.publicAppUrl(path),
}));

import { addSupportCaseNoteAction } from '../../src/app/(admin)/organizer/events/[slug]/support/actions';

describe('addSupportCaseNoteAction mention email idempotency (#924)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('user_author');
    mocks.isResendConfigured.mockReturnValue(true);
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event_1',
      slug: 'demo-event',
      name: 'Demo Event',
    });
    mocks.supportCaseFindFirst.mockResolvedValue({
      id: 'case_1',
      number: 42,
      subject: 'Refund question',
      queueId: 'queue_1',
    });
    mocks.eventMemberFindMany.mockResolvedValue([
      { userId: 'user_organizer', email: 'organizer@example.com' },
    ]);
    mocks.eventMemberFindFirst.mockResolvedValue({
      email: 'organizer@example.com',
      userId: 'user_organizer',
    });
    mocks.supportQueueFindFirst.mockResolvedValue({
      emailUpdatesEnabled: true,
      name: 'General',
    });
    mocks.sendEmail.mockResolvedValue({ success: true, data: { id: 'x' } });
    let noteSeq = 0;
    mocks.supportCaseNoteCreate.mockImplementation(async () => {
      noteSeq += 1;
      return { id: `note_${noteSeq}` };
    });
  });

  it('sends a mention email for a second note mentioning the same person on the same case (not deduped)', async () => {
    // The mention-email fan-out is fire-and-forget (`void notifyCaseCollaborator(...)`)
    // so the action itself resolves before the email promise settles; flush
    // microtasks after each call before asserting on sendEmail.
    const first = await addSupportCaseNoteAction(
      'demo-event',
      'case_1',
      'first note @organizer@example.com',
    );
    await new Promise((resolve) => setImmediate(resolve));
    const second = await addSupportCaseNoteAction(
      'demo-event',
      'case_1',
      'second note @organizer@example.com',
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(2);

    const key1 = mocks.sendEmail.mock.calls[0][0].idempotencyKey as string;
    const key2 = mocks.sendEmail.mock.calls[1][0].idempotencyKey as string;
    expect(key1).not.toBe(key2);
    expect(key1).toContain('note_1');
    expect(key2).toContain('note_2');
    expect(key1).toContain('user_organizer');
    expect(key2).toContain('user_organizer');
  });
});
