/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  attendeeOrgFindMany: vi.fn(),
  attendeeOrgUpdate: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: mocks.eventFindUnique,
    },
    eventAttendeeOrganization: {
      findMany: mocks.attendeeOrgFindMany,
      update: mocks.attendeeOrgUpdate,
    },
    $transaction: mocks.transaction,
  },
}));
vi.mock('@/lib/integrations/slack', () => ({
  normalizeSlackWebhookUrl: vi.fn(),
  sendSlackMessage: vi.fn(),
  SLACK_TRIGGERS: [],
  toSlackSettingsDto: vi.fn(),
}));
vi.mock('@/lib/integrations/discord', () => ({
  normalizeDiscordWebhookUrl: vi.fn(),
  sendDiscordMessage: vi.fn(),
  DISCORD_TRIGGERS: [],
  toDiscordSettingsDto: vi.fn(),
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  reachedTicketMilestones: vi.fn(() => []),
}));

import { reorderAttendeeOrganizations } from '@/app/(admin)/organizer/events/[slug]/settings/actions';

describe('reorderAttendeeOrganizations duplicate-id guard (#322 round 1, Codex MEDIUM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue({ id: 'evt-1', slug: 'space-jam' });
    mocks.attendeeOrgFindMany.mockResolvedValue([
      { id: 'org-a' },
      { id: 'org-b' },
    ]);
    mocks.transaction.mockImplementation(async (ops: unknown[]) => ops);
  });

  it('rejects a forged payload with a duplicate id standing in for a missing one', async () => {
    // Event actually has {org-a, org-b}; a forged [org-a, org-a] payload has
    // the right *length* and every id is a *member* — the old length +
    // membership-only check let this through, double-updating org-a and
    // leaving org-b's displayOrder stale/desynced.
    await expect(
      reorderAttendeeOrganizations('evt-1', ['org-a', 'org-a'])
    ).rejects.toThrow('orderedIds must list every organization for this event.');

    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('accepts a genuine permutation of the exact existing id set', async () => {
    await expect(
      reorderAttendeeOrganizations('evt-1', ['org-b', 'org-a'])
    ).resolves.toBeUndefined();

    expect(mocks.transaction).toHaveBeenCalledTimes(1);
  });

  it('still rejects a payload missing an id (pre-existing exact-set check)', async () => {
    await expect(
      reorderAttendeeOrganizations('evt-1', ['org-a'])
    ).rejects.toThrow('orderedIds must list every organization for this event.');
  });

  it('still rejects a payload containing an unknown id (pre-existing membership check)', async () => {
    await expect(
      reorderAttendeeOrganizations('evt-1', ['org-a', 'org-z'])
    ).rejects.toThrow('orderedIds must list every organization for this event.');
  });
});
