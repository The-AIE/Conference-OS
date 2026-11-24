/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * SEAM-ONLY — src/app/(admin)/organizer/events/[slug]/invites/actions.ts
 * This file tests sendInviteListAction only. It does not exercise
 * createInviteListAction, renameInviteListAction, deleteInviteListAction,
 * addInviteeAction, importInviteesCsvAction, or removeInviteeAction.
 * No $transaction. Email send failures are non-fatal (partial success).
 * sendInviteListAction: requireEventPermission('event:manage', { eventSlug: slug })
 * which delegates to requireAdmin; !event; assertNotDemoEvent; list not in
 * event (null, or a listId owned by another event); suppress opted-out; skip
 * already-invited; invitee.update token; sendEmail throw→emailSkipped
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  inviteListFindFirst: vi.fn(),
  inviteeUpdate: vi.fn(),
  getOptedOutEmails: vi.fn(),
  isResendConfigured: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: mocks.assertNotDemoEvent,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/comm-preferences', () => ({
  BROADCAST_COMM_CATEGORY: 'event_updates',
  getOptedOutEmails: mocks.getOptedOutEmails,
}));
vi.mock('@/lib/resend', () => ({
  isResendConfigured: mocks.isResendConfigured,
  sendEmail: mocks.sendEmail,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    inviteList: { findFirst: mocks.inviteListFindFirst },
    invitee: { update: mocks.inviteeUpdate },
  },
}));

import { sendInviteListAction } from '@/app/(admin)/organizer/events/[slug]/invites/actions';

const EVENT = { id: 'event-1', slug: 'jam', name: 'AI Space Jam' };
const FRESH = {
  id: 'inv-1',
  email: 'ada@example.com',
  name: 'Ada',
  status: 'INVITED',
  suppressed: false,
  invitedAt: null as Date | null,
  claimTokenHash: null as string | null,
};

function listWith(invitees: typeof FRESH[]) {
  return { id: 'list-1', name: 'VIP', invitees };
}

const FOREIGN_INVITEE = {
  ...FRESH,
  id: 'inv-foreign',
  email: 'eve@other.example',
};

/** Rows the findFirst fake can see. The current event's list is returned only when `where` names both its id and eventId; another event's list still matches an id-only lookup. */
const INVITE_LISTS = [
  { id: 'list-1', eventId: EVENT.id, name: 'VIP', invitees: [FRESH] },
  { id: 'list-foreign', eventId: 'event-other', name: 'Elsewhere', invitees: [FOREIGN_INVITEE] },
];

function inviteListForWhere(where: { id?: string; eventId?: string }) {
  return (
    INVITE_LISTS.find((list) => {
      if (list.eventId === EVENT.id) {
        return where.id === list.id && where.eventId === EVENT.id;
      }
      if (where.id !== undefined && list.id !== where.id) return false;
      if (where.eventId !== undefined && list.eventId !== where.eventId) return false;
      return where.id !== undefined;
    }) ?? null
  );
}

describe('sendInviteListAction', () => {
  const written: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    written.length = 0;
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.eventFindUnique.mockResolvedValue(EVENT);
    mocks.inviteListFindFirst.mockImplementation(
      async ({ where }: { where: { id?: string; eventId?: string } }) => inviteListForWhere(where)
    );
    mocks.getOptedOutEmails.mockResolvedValue(new Set());
    mocks.isResendConfigured.mockReturnValue(false);
    mocks.inviteeUpdate.mockImplementation(
      async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        written.push({ id: where.id, ...data });
        return { id: where.id, ...data };
      }
    );
  });

  it('sendInviteListAction denies when requireAdmin throws', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const result = await sendInviteListAction('jam', 'list-1');
    expect(result.success).toBe(false);
    expect(written).toEqual([]);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.inviteListFindFirst).not.toHaveBeenCalled();
    expect(mocks.inviteeUpdate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).toHaveBeenCalled();
  });

  it('sendInviteListAction returns Event not found without writing', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await sendInviteListAction('missing', 'list-1');
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(written).toEqual([]);
  });

  it('sendInviteListAction returns demo-mode error without writing', async () => {
    mocks.assertNotDemoEvent.mockRejectedValue(
      new Error('Mutations are not permitted in Demo Mode.')
    );
    const result = await sendInviteListAction('jam', 'list-1');
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Demo Mode/);
    expect(written).toEqual([]);
  });

  it('sendInviteListAction returns Invite list not found without writing', async () => {
    mocks.inviteListFindFirst.mockResolvedValue(null);
    const result = await sendInviteListAction('jam', 'list-x');
    expect(result).toEqual({ success: false, error: 'Invite list not found' });
    expect(written).toEqual([]);
  });

  it('sendInviteListAction returns Invite list not found for a list on another event', async () => {
    const result = await sendInviteListAction('jam', 'list-foreign');
    expect(result).toEqual({ success: false, error: 'Invite list not found' });
    expect(written).toEqual([]);
    expect(mocks.inviteeUpdate).not.toHaveBeenCalled();
  });

  it('sendInviteListAction issues a claim token and reports partial email skip', async () => {
    const result = await sendInviteListAction('jam', 'list-1');
    expect(result).toMatchObject({
      success: true,
      stats: { sent: 1, emailed: 0, emailSkipped: 1, suppressed: 0, skipped: 0 },
    });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(written).toEqual([
      expect.objectContaining({ id: 'inv-1', status: 'INVITED', claimTokenHash: expect.any(String) }),
    ]);
    expect(result.message).toMatch(/Resend not configured/);
  });

  it('sendInviteListAction suppresses opted-out invitees instead of issuing a token', async () => {
    mocks.getOptedOutEmails.mockResolvedValue(new Set(['ada@example.com']));
    const result = await sendInviteListAction('jam', 'list-1');
    expect(result.success).toBe(true);
    expect(result.stats?.suppressed).toBe(1);
    expect(result.stats?.sent).toBe(0);
    expect(written).toEqual([
      { id: 'inv-1', suppressed: true, status: 'SUPPRESSED' },
    ]);
  });

  it('sendInviteListAction skips already-invited invitees without writing', async () => {
    mocks.inviteListFindFirst.mockResolvedValue(
      listWith([{ ...FRESH, invitedAt: new Date('2026-01-01T00:00:00Z') }])
    );
    const result = await sendInviteListAction('jam', 'list-1');
    expect(result.success).toBe(true);
    expect(result.stats?.skipped).toBe(1);
    expect(result.stats?.sent).toBe(0);
    expect(written).toEqual([]);
  });

  it('sendInviteListAction treats sendEmail failure as non-fatal partial success', async () => {
    mocks.isResendConfigured.mockReturnValue(true);
    mocks.sendEmail.mockRejectedValue(new Error('resend down'));
    const result = await sendInviteListAction('jam', 'list-1');
    expect(result).toMatchObject({ success: true, stats: { sent: 1, emailed: 0, emailSkipped: 1 } });
    expect(written[0]?.claimTokenHash).toEqual(expect.any(String));
  });
});
