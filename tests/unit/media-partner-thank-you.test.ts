/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1248 — thank-you email resolves THAT event's mailing list via
 * resolveEspBinding + event ESP, respects opt-outs, no hardcoded global list.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  resolveEspBinding: vi.fn(),
  getEspProvider: vi.fn(),
  sponsorTierFindMany: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationCount: vi.fn(),
  domainEventFindUnique: vi.fn(),
  sendEmail: vi.fn(),
  recordActivity: vi.fn(),
  getOptedOutEmails: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    sponsorTier: { findMany: mocks.sponsorTierFindMany },
    eventSponsor: { findMany: mocks.eventSponsorFindMany },
    registration: {
      findMany: mocks.registrationFindMany,
      count: mocks.registrationCount,
    },
    domainEvent: { findUnique: mocks.domainEventFindUnique },
  },
}));

vi.mock('@/lib/site-integration-settings', () => ({
  resolveEspBinding: mocks.resolveEspBinding,
}));

vi.mock('@/lib/esp', () => ({
  getEspProvider: mocks.getEspProvider,
}));

vi.mock('@/lib/resend', () => ({
  sendEmail: mocks.sendEmail,
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));

vi.mock('@/lib/comm-preferences', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const actual = await vi.importActual<typeof import('@/lib/comm-preferences')>(
    '@/lib/comm-preferences'
  );
  return {
    ...actual,
    getOptedOutEmails: mocks.getOptedOutEmails,
  };
});

import {
  buildMediaPartnerThankYouHtml,
  resolveThankYouMailingList,
  sendMediaPartnerThankYouEmail,
} from '@/lib/media-partner-thank-you';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordActivity.mockResolvedValue({ ok: true, id: 'a', created: true });
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.domainEventFindUnique.mockResolvedValue(null);
  mocks.getOptedOutEmails.mockResolvedValue(new Set());
  // Attendee total for truncation reporting. Tests that care about the cap
  // override this; the default is a small number so no cap is hit.
  mocks.registrationCount.mockResolvedValue(2);
  mocks.getEspProvider.mockResolvedValue({
    addContact: vi.fn(),
    updateContact: vi.fn(),
    applyTag: vi.fn(),
    removeTag: vi.fn(),
    getContact: vi.fn(),
    listActiveEmails: vi.fn().mockResolvedValue([]),
  });
});

describe('resolveThankYouMailingList (#1248)', () => {
  it('prefers THAT event\'s own ESP list when fully configured', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'pub_event_specific',
    });
    // Site binding would return a different list if used — must not win.
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'site_binding_list_xyz',
    });

    const result = await resolveThankYouMailingList('event-1');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.espListId).toBe('pub_event_specific');
      expect(result.espListId).not.toBe('site_binding_list_xyz');
      expect(result.source).toBe('event');
    }
    // Still passes eventFallback so dual-read stays wired.
    expect(mocks.resolveEspBinding).toHaveBeenCalledWith({
      eventFallback: {
        espEnabled: true,
        espProvider: 'BEEHIIV',
        espListId: 'pub_event_specific',
      },
    });
    expect(mocks.getEspProvider).toHaveBeenCalledWith(
      'BEEHIIV',
      'pub_event_specific'
    );
  });

  it('does not fall back to a hardcoded global list when binding is empty', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      espEnabled: false,
      espProvider: null,
      espListId: null,
    });
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: false,
      espProvider: null,
      espListId: null,
    });

    const result = await resolveThankYouMailingList('event-1');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/mailing list is not configured/i);
    }
    // Must not invent BEEHIIV_PUBLICATION_ID or a constant list id.
    expect(mocks.getEspProvider).not.toHaveBeenCalled();
  });

  it('uses resolveEspBinding dual-read when event has no list of its own', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      espEnabled: false,
      espProvider: null,
      espListId: null,
    });
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'site_or_fallback_list',
    });

    const result = await resolveThankYouMailingList('event-1');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.espListId).toBe('site_or_fallback_list');
      expect(result.source).toBe('site_or_fallback');
    }
    expect(mocks.resolveEspBinding).toHaveBeenCalledWith({
      eventFallback: {
        espEnabled: false,
        espProvider: null,
        espListId: null,
      },
    });
  });
});

describe('sendMediaPartnerThankYouEmail (#1248)', () => {
  function seedHappyPath() {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Test Conf',
      slug: 'test-event',
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'pub_event_specific',
    });
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'pub_event_specific',
    });
    mocks.sponsorTierFindMany.mockResolvedValue([{ id: 'tier-m' }]);
    mocks.eventSponsorFindMany.mockResolvedValue([
      {
        id: 'es-1',
        logoUrl: null,
        ctaTitle: 'Visit',
        ctaDescription: null,
        ctaUrl: 'https://partner.example',
        ctaLabel: 'Learn more',
        sponsor: {
          companyName: 'Partner Outlet',
          logoUrl: null,
          description: 'We cover AI.',
        },
      },
    ]);
    mocks.registrationFindMany.mockResolvedValue([
      { id: 'r1', email: 'a@example.com' },
      { id: 'r2', email: 'b@example.com' },
    ]);
  }

  it('sends to attendees + ESP list members and records resolved list id', async () => {
    seedHappyPath();
    const listEmails = vi
      .fn()
      .mockResolvedValue(['list-only@example.com', 'a@example.com']);

    const result = await sendMediaPartnerThankYouEmail({
      eventId: 'event-1',
      listEmails,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.attendeeSent).toBe(2);
      expect(result.listSent).toBe(1); // list-only; a@example.com deduped
      expect(result.mailingListId).toBe('pub_event_specific');
      expect(result.mailingListProvider).toBe('BEEHIIV');
      expect(result.partnerCount).toBe(1);
    }
    // 2 attendees + 1 unique list member
    expect(mocks.sendEmail).toHaveBeenCalledTimes(3);
    expect(listEmails).toHaveBeenCalledWith(
      expect.objectContaining({
        espProvider: 'BEEHIIV',
        espListId: 'pub_event_specific',
      })
    );
    // Every send uses an idempotency key (no duplicate on retry).
    for (const call of mocks.sendEmail.mock.calls) {
      expect(call[0].idempotencyKey).toMatch(/^mp-thank-you:event-1:/);
    }
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'media_partner.thank_you.sent',
        idempotencyKey: 'thank-you:event-1',
        fields: expect.objectContaining({
          mailingListId: 'pub_event_specific',
          status: 'completed',
        }),
      })
    );
  });

  it('reports truncation instead of silently dropping recipients past the cap', async () => {
    seedHappyPath();
    // 2 attendees returned by the capped fetch, but 3000 are messageable.
    mocks.registrationCount.mockResolvedValue(3000);

    const result = await sendMediaPartnerThankYouEmail({
      eventId: 'event-1',
      maxRecipients: 2,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      // The organizer must be able to tell this did not reach everyone.
      expect(result.truncated).toBe(true);
      expect(result.attendeeTotal).toBe(3000);
      expect(result.recipientCap).toBe(2);
    }
  });

  it('does not report truncation when the whole audience fit', async () => {
    seedHappyPath();
    mocks.registrationCount.mockResolvedValue(2);

    const result = await sendMediaPartnerThankYouEmail({
      eventId: 'event-1',
      maxRecipients: 50,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.truncated).toBe(false);
      expect(result.attendeeTotal).toBe(2);
    }
  });

  it('does not send to opted-out recipients', async () => {
    seedHappyPath();
    mocks.getOptedOutEmails.mockResolvedValue(
      new Set(['a@example.com'])
    );

    const result = await sendMediaPartnerThankYouEmail({
      eventId: 'event-1',
      listEmails: async () => [],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.attendeeSent).toBe(1);
      expect(result.skippedOptOut).toBe(1);
    }
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail.mock.calls[0][0].to).toBe('b@example.com');
  });

  it('reports failure when all deliveries fail (not success)', async () => {
    seedHappyPath();
    mocks.sendEmail.mockResolvedValue({ success: false, code: 'ERR' });

    const result = await sendMediaPartnerThankYouEmail({
      eventId: 'event-1',
      listEmails: async () => [],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/failed to deliver/i);
    }
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('refuses a second send when activity claim already exists', async () => {
    seedHappyPath();
    mocks.domainEventFindUnique.mockResolvedValue({ id: 'act_prior' });

    const result = await sendMediaPartnerThankYouEmail({ eventId: 'event-1' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/already sent/i);
    }
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('refuses to send when ESP binding is missing (no global list)', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Test Conf',
      slug: 'test-event',
      espEnabled: false,
      espProvider: null,
      espListId: null,
    });
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: false,
      espProvider: null,
      espListId: null,
    });

    const result = await sendMediaPartnerThankYouEmail({ eventId: 'event-1' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/mailing list/i);
    }
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});

describe('buildMediaPartnerThankYouHtml', () => {
  it('includes partner name and CTA url', () => {
    const html = buildMediaPartnerThankYouHtml({
      eventName: 'Test Conf',
      partners: [
        {
          eventSponsorId: 'es-1',
          companyName: 'Partner Outlet',
          logoUrl: null,
          description: 'News',
          ctaTitle: 'Subscribe',
          ctaDescription: null,
          ctaUrl: 'https://partner.example/sub',
          ctaLabel: 'Subscribe now',
          publicPagePath: '/events/test/sponsors/es-1',
        },
      ],
    });
    expect(html).toContain('Partner Outlet');
    expect(html).toContain('https://partner.example/sub');
    expect(html).toContain('Subscribe now');
  });
});
