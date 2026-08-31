/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSiteOrganizationId: vi.fn(),
  ensureDefaultSupportQueues: vi.fn(),
  queueFindMany: vi.fn(),
  queueFindUnique: vi.fn(),
  eventFindUnique: vi.fn(),
  eventFindMany: vi.fn(),
  ruleFindMany: vi.fn(),
  contactFindUnique: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  orgFindUnique: vi.fn(),
}));

vi.mock('@/lib/crm/contact-spine', () => ({
  getSiteOrganizationId: mocks.getSiteOrganizationId,
}));
vi.mock('@/lib/support/queues', () => ({
  ensureDefaultSupportQueues: mocks.ensureDefaultSupportQueues,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    supportQueue: {
      findMany: mocks.queueFindMany,
      findUnique: mocks.queueFindUnique,
    },
    queueRoutingRule: { findMany: mocks.ruleFindMany },
    event: {
      findUnique: mocks.eventFindUnique,
      findMany: mocks.eventFindMany,
    },
    crmContact: { findUnique: mocks.contactFindUnique },
    eventSponsor: { findMany: mocks.eventSponsorFindMany },
    organization: { findUnique: mocks.orgFindUnique },
  },
}));

import {
  eligibleCurrentUpcomingWhere,
  resolveEventAndQueue,
  resolveOpenSponsorshipDealsForSender,
  suggestEventIdFromSubject,
} from '@/lib/support/cross-event-routing';

const SPONSORS_Q = { id: 'q-sponsors', eventId: 'evt-1', inboundAddress: null };

describe('eligibleCurrentUpcomingWhere (#1745)', () => {
  it('matches the public directory upcoming predicate: PUBLISHED and endDate >= now', () => {
    const now = new Date('2026-08-30T12:00:00.000Z');
    expect(eligibleCurrentUpcomingWhere(now)).toEqual({
      status: 'PUBLISHED',
      endDate: { gte: now },
    });
  });
});

describe('suggestEventIdFromSubject (#1745)', () => {
  it('suggests only when exactly one event name appears; never used to auto-route', () => {
    const events = [
      { id: 'a', name: 'All Things AI 2026' },
      { id: 'b', name: 'Orbital Summit' },
    ];
    expect(
      suggestEventIdFromSubject('Booth question for All Things AI 2026', events),
    ).toBe('a');
    expect(suggestEventIdFromSubject('Hello', events)).toBeNull();
    expect(
      suggestEventIdFromSubject(
        'All Things AI 2026 and Orbital Summit',
        events,
      ),
    ).toBeNull();
  });
});

describe('resolveEventAndQueue (#1745 ordered tiers)', () => {
  const originalInboundDomain = process.env.SUPPORT_INBOUND_DOMAIN;

  beforeEach(() => {
    vi.resetAllMocks();
    process.env.SUPPORT_INBOUND_DOMAIN = 'support.allthingsai.org';
    mocks.queueFindMany.mockResolvedValue([]);
    mocks.queueFindUnique.mockResolvedValue(SPONSORS_Q);
    mocks.ruleFindMany.mockResolvedValue([]);
    mocks.eventFindUnique.mockResolvedValue(null);
    mocks.eventFindMany.mockResolvedValue([]);
    mocks.contactFindUnique.mockResolvedValue(null);
    mocks.orgFindUnique.mockResolvedValue(null);
    mocks.getSiteOrganizationId.mockResolvedValue('org-1');
    mocks.ensureDefaultSupportQueues.mockResolvedValue({ created: 0, queues: [] });
  });

  afterEach(() => {
    if (originalInboundDomain === undefined) {
      delete process.env.SUPPORT_INBOUND_DOMAIN;
    } else {
      process.env.SUPPORT_INBOUND_DOMAIN = originalInboundDomain;
    }
  });

  it('generic ATA alias: exact inboundAddress match wins', async () => {
    mocks.queueFindMany.mockResolvedValue([
      {
        id: 'q-ata',
        eventId: 'evt-ata',
        inboundAddress: 'sponsors@support.allthingsai.org',
      },
    ]);
    const routed = await resolveEventAndQueue({
      toAddresses: ['sponsors@support.allthingsai.org'],
      fromEmail: 'unknown@example.com',
      subject: 'Hello',
    });
    expect(routed).toEqual({
      eventId: 'evt-ata',
      queueId: 'q-ata',
      via: 'inbound_address',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('explicit +event-slug routes to that event\'s Sponsors queue', async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: 'evt-2026', slug: 'ata-2026' });
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sp', eventId: 'evt-2026' });
    const routed = await resolveEventAndQueue({
      toAddresses: ['sponsors+ata-2026@support.allthingsai.org'],
      fromEmail: 'rep@sponsor.com',
      subject: 'Hello',
    });
    expect(routed).toEqual({
      eventId: 'evt-2026',
      queueId: 'q-sp',
      via: 'sponsors_plus_slug',
    });
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: 'ata-2026' },
      select: { id: true, slug: true },
    });
  });

  it('plus-tag alias beats a generic inboundAddress match', async () => {
    mocks.queueFindMany.mockResolvedValue([
      {
        id: 'q-generic',
        eventId: 'evt-generic',
        inboundAddress: 'sponsors@support.allthingsai.org',
      },
    ]);
    mocks.eventFindUnique.mockResolvedValue({ id: 'evt-2026', slug: 'ata-2026' });
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sp', eventId: 'evt-2026' });
    const routed = await resolveEventAndQueue({
      toAddresses: [
        'sponsors@support.allthingsai.org',
        'sponsors+ata-2026@support.allthingsai.org',
      ],
      fromEmail: 'rep@sponsor.com',
      subject: 'Hello',
    });
    expect(routed).toEqual({
      eventId: 'evt-2026',
      queueId: 'q-sp',
      via: 'sponsors_plus_slug',
    });
  });

  it('rejects a plus-tag on an attacker-controlled domain', async () => {
    mocks.queueFindMany.mockResolvedValue([
      {
        id: 'q-generic',
        eventId: 'evt-generic',
        inboundAddress: 'sponsors@support.allthingsai.org',
      },
    ]);
    const routed = await resolveEventAndQueue({
      toAddresses: [
        'sponsors@support.allthingsai.org',
        'sponsors+ata-2026@attacker.example',
      ],
      fromEmail: 'unknown@example.com',
      subject: 'Hello',
    });
    expect(routed).toEqual({
      eventId: 'evt-generic',
      queueId: 'q-generic',
      via: 'inbound_address',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('unique open deal routes to that deal\'s event', async () => {
    mocks.contactFindUnique.mockResolvedValue({
      id: 'c1',
      links: [{ subjectId: 'es-1', eventId: 'evt-deal' }],
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', eventId: 'evt-deal', paid: false, pipelineStage: 'COMMITTED' },
    ]);
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sp', eventId: 'evt-deal' });
    const routed = await resolveEventAndQueue({
      toAddresses: ['sponsors@allthingsai.org'],
      fromEmail: 'rep@sponsor.com',
      subject: 'Hello',
    });
    expect(routed).toEqual({
      eventId: 'evt-deal',
      queueId: 'q-sp',
      via: 'unique_open_deal',
    });
  });

  it('unique open deal beats a generic inboundAddress match', async () => {
    mocks.queueFindMany.mockResolvedValue([
      {
        id: 'q-generic',
        eventId: 'evt-generic',
        inboundAddress: 'sponsors@support.allthingsai.org',
      },
    ]);
    mocks.contactFindUnique.mockResolvedValue({
      id: 'c1',
      links: [{ subjectId: 'es-1', eventId: 'evt-deal' }],
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', eventId: 'evt-deal', paid: false, pipelineStage: 'COMMITTED' },
    ]);
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sp', eventId: 'evt-deal' });
    const routed = await resolveEventAndQueue({
      toAddresses: ['sponsors@support.allthingsai.org'],
      fromEmail: 'rep@sponsor.com',
      subject: 'Hello',
    });
    expect(routed).toEqual({
      eventId: 'evt-deal',
      queueId: 'q-sp',
      via: 'unique_open_deal',
    });
  });

  it('unique open deal beats a cross-event TO_ADDRESS rule', async () => {
    mocks.ruleFindMany.mockResolvedValue([
      {
        id: 'rule-1',
        eventId: 'evt-rule',
        queueId: 'q-rule',
        matchKind: 'TO_ADDRESS',
        matchValue: 'sponsors@allthingsai.org',
        priority: 1,
        enabled: true,
      },
    ]);
    mocks.contactFindUnique.mockResolvedValue({
      id: 'c1',
      links: [{ subjectId: 'es-1', eventId: 'evt-deal' }],
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'es-1', eventId: 'evt-deal', paid: false, pipelineStage: 'COMMITTED' },
    ]);
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sp', eventId: 'evt-deal' });
    const routed = await resolveEventAndQueue({
      toAddresses: ['sponsors@allthingsai.org'],
      fromEmail: 'rep@sponsor.com',
      subject: 'Hello',
    });
    expect(routed).toEqual({
      eventId: 'evt-deal',
      queueId: 'q-sp',
      via: 'unique_open_deal',
    });
  });

  it('explicit Organization.sponsorshipInboxEventId is used when no tighter match', async () => {
    mocks.orgFindUnique.mockResolvedValue({
      sponsorshipInboxEventId: 'evt-default',
      sponsorshipInboxEvent: { id: 'evt-default', slug: 'ata-2027' },
    });
    mocks.queueFindUnique.mockResolvedValue({
      id: 'q-sp',
      eventId: 'evt-default',
    });
    const routed = await resolveEventAndQueue({
      toAddresses: ['sponsors@allthingsai.org'],
      fromEmail: 'unknown@example.com',
      subject: 'Hello',
    });
    expect(routed).toEqual({
      eventId: 'evt-default',
      queueId: 'q-sp',
      via: 'sponsorship_inbox_event',
    });
  });

  it('single current/upcoming event routes there', async () => {
    mocks.eventFindMany.mockResolvedValue([{ id: 'evt-only', slug: 'ata' }]);
    mocks.queueFindUnique.mockResolvedValue({ id: 'q-sp', eventId: 'evt-only' });
    const now = new Date('2026-08-30T12:00:00.000Z');
    const routed = await resolveEventAndQueue({
      toAddresses: ['sponsors@allthingsai.org'],
      fromEmail: 'unknown@example.com',
      subject: 'Hello',
      now,
    });
    expect(routed).toEqual({
      eventId: 'evt-only',
      queueId: 'q-sp',
      via: 'single_current_upcoming',
    });
    expect(mocks.eventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'PUBLISHED', endDate: { gte: now } },
      }),
    );
  });

  it('ambiguous / unroutable returns null (never sole-default-queue, never first row)', async () => {
    mocks.eventFindMany.mockResolvedValue([
      { id: 'evt-a', slug: 'a' },
      { id: 'evt-b', slug: 'b' },
    ]);
    const routed = await resolveEventAndQueue({
      toAddresses: ['sponsors@allthingsai.org'],
      fromEmail: 'unknown@example.com',
      subject: 'Hello',
    });
    expect(routed).toBeNull();
  });

  it('subject-line event names do not auto-route', async () => {
    mocks.eventFindMany.mockResolvedValue([
      { id: 'evt-a', slug: 'a' },
      { id: 'evt-b', slug: 'b' },
    ]);
    const routed = await resolveEventAndQueue({
      toAddresses: ['sponsors@allthingsai.org'],
      fromEmail: 'unknown@example.com',
      subject: 'Question about All Things AI 2026',
    });
    expect(routed).toBeNull();
  });
});

describe('resolveOpenSponsorshipDealsForSender (#1745)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSiteOrganizationId.mockResolvedValue('org-1');
  });

  it('returns only open (forecast-stage) EVENT_SPONSOR deals across events', async () => {
    mocks.contactFindUnique.mockResolvedValue({
      id: 'c1',
      links: [
        { subjectId: 'open-1', eventId: 'evt-1' },
        { subjectId: 'lost-1', eventId: 'evt-2' },
        { subjectId: 'paid-1', eventId: 'evt-3' },
      ],
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'open-1', eventId: 'evt-1', paid: false, pipelineStage: 'PROPOSAL' },
      { id: 'lost-1', eventId: 'evt-2', paid: false, pipelineStage: 'LOST' },
      { id: 'paid-1', eventId: 'evt-3', paid: true, pipelineStage: 'PAID' },
    ]);
    const deals = await resolveOpenSponsorshipDealsForSender('Rep@Sponsor.COM');
    expect(deals).toEqual([{ eventId: 'evt-1', eventSponsorId: 'open-1' }]);
  });

  it('returns multiple open deals so the router can fail through', async () => {
    mocks.contactFindUnique.mockResolvedValue({
      id: 'c1',
      links: [
        { subjectId: 'a', eventId: 'evt-1' },
        { subjectId: 'b', eventId: 'evt-2' },
      ],
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: 'a', eventId: 'evt-1', paid: false, pipelineStage: 'LEAD' },
      { id: 'b', eventId: 'evt-2', paid: false, pipelineStage: 'COMMITTED' },
    ]);
    const deals = await resolveOpenSponsorshipDealsForSender('rep@sponsor.com');
    expect(deals).toHaveLength(2);
  });
});
