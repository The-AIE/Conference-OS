/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as LoggerModule from '@/lib/logger';
import type * as TravelWriter from '@/lib/event-page-config-write'; import { MAX_VALUE_BULLETS, parseValueBullets } from '@/lib/justification-letter'; import { Prisma } from '@prisma/client'; import { appError } from '@/lib/errors'; import { redirect, notFound } from 'next/navigation';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  eventUpdate: vi.fn(),
  justification: vi.fn(), log: vi.fn(), warn: vi.fn(),
  venueCreate: vi.fn(), venueFindUnique: vi.fn(), queryRaw: vi.fn(),
  venueUpdate: vi.fn(),
  sessionFindUnique: vi.fn(),
  virtualSessionFindUnique: vi.fn(),
  virtualSessionCreate: vi.fn(),
  virtualSessionUpdate: vi.fn(),
  $transaction: vi.fn(),
}));

vi.mock('@/lib/event-page-config-write', async importOriginal => ({ ...await importOriginal<typeof TravelWriter>(), writeEventTravelContent: vi.fn() })); vi.mock('@/lib/logger', () => ({ createLogger: () => ({ error: mocks.log, warn: mocks.warn }) }));
vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: mocks.eventFindUnique,
      update: mocks.eventUpdate,
    },
    eventJustificationConfig: { upsert: mocks.justification },
    venue: {
      findUnique: mocks.venueFindUnique,
      create: mocks.venueCreate,
      update: mocks.venueUpdate,
    },
    session: {
      findUnique: mocks.sessionFindUnique,
      findMany: vi.fn().mockResolvedValue([]),
    },
    sessionSpeaker: { findMany: vi.fn().mockResolvedValue([]) },
    ticketType: { findMany: vi.fn().mockResolvedValue([]) },
    sponsor: { findMany: vi.fn().mockResolvedValue([]) },
    faqItem: { findMany: vi.fn().mockResolvedValue([]) },
    virtualSession: {
      findUnique: mocks.virtualSessionFindUnique,
      create: mocks.virtualSessionCreate,
      update: mocks.virtualSessionUpdate,
    },
    // #1193 updateEventDetails writes inside $transaction; run the callback
    // against a tx that shares the same event.update / event.findUnique
    // mocks. #1425's publish gate now re-checks inside the transaction
    // (via tx), so tx needs the same seeded-row query surface as `prisma`.
    $transaction: (fn: (tx: {
      venue: { findUnique: typeof mocks.venueFindUnique; create: typeof mocks.venueCreate; update: typeof mocks.venueUpdate };
      $queryRaw: typeof mocks.queryRaw;
      event: { update: typeof mocks.eventUpdate; findUnique: typeof mocks.eventFindUnique };
      session: { deleteMany: ReturnType<typeof vi.fn>; findMany: ReturnType<typeof vi.fn> };
      sessionSpeaker: { findMany: ReturnType<typeof vi.fn> };
      ticketType: { findMany: ReturnType<typeof vi.fn> };
      sponsor: { findMany: ReturnType<typeof vi.fn> };
      faqItem: { findMany: ReturnType<typeof vi.fn> };
      cfpSubmission: { updateMany: ReturnType<typeof vi.fn> };
      auditLog: { create: ReturnType<typeof vi.fn> };
    }) => unknown) => {
      mocks.$transaction();
      return fn({
        $queryRaw: mocks.queryRaw,
        venue: { findUnique: mocks.venueFindUnique, create: mocks.venueCreate, update: mocks.venueUpdate },
        event: { update: mocks.eventUpdate, findUnique: mocks.eventFindUnique },
        session: { deleteMany: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
        sessionSpeaker: { findMany: vi.fn().mockResolvedValue([]) },
        ticketType: { findMany: vi.fn().mockResolvedValue([]) },
        sponsor: { findMany: vi.fn().mockResolvedValue([]) },
        faqItem: { findMany: vi.fn().mockResolvedValue([]) },
        cfpSubmission: { updateMany: vi.fn() },
        auditLog: { create: vi.fn() },
      });
    },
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

import {
  updateAiAgent, updateEventTicketConfig, updateEventJustificationConfig, updateCfpConfig, updatePolicies, updateEventVenue,
  updateBranding,
  updateEventDetails,
} from '@/app/(admin)/organizer/events/[slug]/settings/actions';
import {
  createVenue,
  updateVenue,
} from '@/app/(admin)/organizer/venues/actions';
import {
  createVirtualSession,
  updateVirtualSession,
} from '@/app/(admin)/organizer/events/[slug]/virtual/actions';

const venueInput = {
  name: 'Convention Center',
  address: '1 Main Street',
  city: 'Raleigh',
  state: 'NC',
  zip: '27601',
  country: 'USA',
};

const aiSettings = { agentEnabled: true, agentName: 'Guide', agentContext: null, agentGreeting: null, agentAvatarUrl: null, supportEmail: null }; const brandingSettings = { logoUrl: null, themePrimaryColor: null, themeAccentColor: null, themeDarkBg: null, themeFont: null, themeButtonStyle: null }; const justificationSettings = { enabled: true, valueBullets: [], roiHourlyRate: null, roiHoursSavedPerWeek: null, showRoiMath: true, showKnowledgeShare: true, receiptLine: null, introOverride: null, closingOverride: null };
  const ticketSettings = { totalCapacity: null, ticketSaleOpen: true, ticketTransfersEnabled: false, externalTicketUrl: null }; const missingActions = [ { name: 'branding', run: () => updateBranding('event-1', brandingSettings), write: mocks.eventUpdate }, { name: 'justification', run: () => updateEventJustificationConfig('event-1', justificationSettings), write: mocks.justification }, { name: 'ticket', run: () => updateEventTicketConfig('event-1', ticketSettings), write: mocks.eventUpdate }, ];
describe('URL save action boundaries', () => {
  it.each(missingActions)('returns a definite refusal without a claimed write for missing $name', async ({ name, run }) => { if (name !== 'ticket') mocks.eventFindUnique.mockResolvedValueOnce(null); if (name === 'ticket') mocks.eventUpdate.mockRejectedValueOnce(Object.assign(new Error('SENTINEL_INTERNAL_ERROR'), { code: 'P2025' })); await expect(run()).resolves.toEqual({ ok: false, code: 'ERR_API_002', error: 'Not found' });
  expect(mocks.eventUpdate).toHaveBeenCalledTimes(name === 'ticket' ? 1 : 0); expect(mocks.justification).not.toHaveBeenCalled(); expect(mocks.revalidatePath).not.toHaveBeenCalled(); }); it.each(missingActions)('keeps write-unknown, post-write and Next control flow uncertain for $name', async ({ run, write }) => { const failure = new Error('SENTINEL_INTERNAL_ERROR'); write.mockRejectedValueOnce(failure); await expect(run()).rejects.toBe(failure);
  expect(mocks.revalidatePath).not.toHaveBeenCalled(); mocks.revalidatePath.mockImplementationOnce(() => { throw failure; }); await expect(run()).rejects.toBe(failure);
    let control: unknown; try { notFound(); } catch (error) { control = Object.assign(error as object, { code: 'P2025' }); } write.mockRejectedValueOnce(control); await expect(run()).rejects.toBe(control); expect(write).toHaveBeenCalledTimes(3); }); it.each(['ticket-url', 'roi', 'bullets', 'avatar', 'missing-row'] as const)('preserves known settings validation and truncation: %s', async kind => { let result: unknown; if (kind === 'ticket-url') result = await updateEventTicketConfig('event-1', { totalCapacity: null, ticketSaleOpen: true, ticketTransfersEnabled: false, externalTicketUrl: 'foo' });
  else if (kind === 'avatar' || kind === 'missing-row') { if (kind === 'missing-row') mocks.eventUpdate.mockRejectedValueOnce(Object.assign(new Error('SENTINEL_INTERNAL_ERROR'), { code: 'P2025' })); result = await updateAiAgent('event-1', { ...aiSettings, agentAvatarUrl: kind === 'avatar' ? 'foo' : null });
    } else result = await updateEventJustificationConfig('event-1', { enabled: true, valueBullets: kind === 'bullets' ? Array(6).fill('Value') : [], roiHourlyRate: kind === 'roi' ? 100001 : null, roiHoursSavedPerWeek: null, showRoiMath: true, showKnowledgeShare: true, receiptLine: null, introOverride: null, closingOverride: null }); const messages = { 'ticket-url': ['ERR_API_010', 'External ticket URL must be a valid HTTPS web address.'], roi: ['ERR_API_012', 'ROI values must be realistic (100,000 or less).'], avatar: ['ERR_API_011', 'Agent avatar URL must be a valid web address.'], 'missing-row': ['ERR_API_002', 'Not found'] };
  if (kind === 'bullets') { expect(result).toEqual({ success: true }); expect(mocks.justification.mock.calls[0][0].update.valueBullets).toEqual(Array(MAX_VALUE_BULLETS).fill('Value')); expect(mocks.justification).toHaveBeenCalledTimes(1); expect(mocks.eventUpdate).not.toHaveBeenCalled(); expect(mocks.revalidatePath).toHaveBeenCalledTimes(2); } else {
    expect(result).toEqual({ ok: false, code: messages[kind][0], error: messages[kind][1] }); expect(mocks.eventUpdate).toHaveBeenCalledTimes(kind === 'missing-row' ? 1 : 0); expect(mocks.justification).not.toHaveBeenCalled(); expect(mocks.revalidatePath).not.toHaveBeenCalled(); } expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('SENTINEL_INTERNAL_ERROR'); }); it('returns a serializable AI acknowledgement and no raw Event after a committed write', async () => { const result = await updateAiAgent('event-1', aiSettings);
  expect(result).toEqual({ ok: true, data: null }); expect(mocks.eventUpdate.mock.calls[0][0].data.agentEnabled).toBe(true); expect(mocks.revalidatePath).toHaveBeenCalledTimes(1); }); it.each([['authorization', 'ERR_AUTH_002'], ['database', 'P1001']] as const)('returns a safe AI failure before commit on %s failure', async (stage, errorCode) => { const failure = Object.assign(new Error('SENTINEL_INTERNAL_ERROR provider database HTTP 503'), { code: errorCode, response: 'RAW_PROVIDER_RESPONSE', subject: 'SUBJECT_DATA_SENTINEL' });
    (stage === 'authorization' ? mocks.requireAdmin : mocks.eventUpdate).mockRejectedValueOnce(failure); if (stage === 'authorization') await expect(updateAiAgent('event-1', aiSettings)).rejects.toBe(failure); else expect(await updateAiAgent('event-1', aiSettings)).toEqual({ ok: false, error: 'Save could not be confirmed. Your changes may or may not have been saved; check the current value before retrying.' }); expect(mocks.log).toHaveBeenCalledTimes(stage === 'authorization' ? 0 : 1);
  if (stage !== 'authorization') expect(mocks.log.mock.calls[0][2]).toEqual({ stage: 'write', code: 'ERR_DB_001', kind: 'Error', errorCode }); expect(JSON.stringify(mocks.log.mock.calls)).not.toMatch(/SENTINEL_INTERNAL_ERROR|provider|database|HTTP|503|RAW_PROVIDER_RESPONSE|SUBJECT_DATA_SENTINEL/); expect(mocks.revalidatePath).not.toHaveBeenCalled(); expect(mocks.eventUpdate).toHaveBeenCalledTimes(stage === 'authorization' ? 0 : 1);
  }); it.each(['expired session', 'permission redirect', 'not found'])('preserves AI authorization control flow for %s', async kind => {
    let control: unknown; try { if (kind === 'not found') notFound(); else redirect(kind === 'expired session' ? '/sign-in' : '/organizer'); } catch (error) { control = error; } mocks.requireAdmin.mockRejectedValueOnce(control); await expect(updateAiAgent('event-1', aiSettings)).rejects.toBe(control); expect(mocks.requireEventPermission).toHaveBeenCalledExactlyOnceWith('event:manage', { eventId: 'event-1' }); expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  expect(mocks.eventUpdate).not.toHaveBeenCalled(); expect(mocks.revalidatePath).not.toHaveBeenCalled(); }); it('does not declare a failed AI save when post-commit revalidation rejects', async () => { mocks.revalidatePath.mockImplementationOnce(() => { throw new Error('SENTINEL_INTERNAL_ERROR'); }); await expect(updateAiAgent('event-1', aiSettings)).rejects.toThrow('SENTINEL_INTERNAL_ERROR'); expect(mocks.eventUpdate).toHaveBeenCalledTimes(1);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.justification.mockResolvedValue({});
    // #661 updateBranding reads features before update for visual_template merge.
    // #1193 updateEventDetails also reads start/end + session count first.
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      slug: 'cosmic-2027',
      name: 'Cosmic',
      status: 'DRAFT',
      seedBatch: null,
      features: {},
      startDate: new Date('2027-04-08T12:00:00.000Z'),
      endDate: new Date('2027-04-09T20:00:00.000Z'),
      _count: { sessions: 0 },
    });
    mocks.eventUpdate.mockImplementation(({ data }) =>
      Promise.resolve({ id: 'event-1', slug: 'cosmic-2027', ...data })
    );
    mocks.venueFindUnique.mockResolvedValue({ ...venueInput, id: 'venue-1', name: 'Original', website: 'https://existing.example/', mapUrl: null, floorPlanUrl: null });
    mocks.venueCreate.mockResolvedValue({ id: 'venue-1' });
    mocks.venueUpdate.mockResolvedValue({ id: 'venue-1' });
    mocks.sessionFindUnique.mockResolvedValue({ id: 'session-1', virtualSession: null });
    mocks.virtualSessionFindUnique.mockResolvedValue({ id: 'virtual-1' });
    mocks.virtualSessionCreate.mockResolvedValue({ id: 'virtual-1' });
    mocks.virtualSessionUpdate.mockResolvedValue({ id: 'virtual-1' });
  });
  it.each(['http://cdn.example.com/logo.png', 'cdn.example.com/logo.png',
    'https://user:pass@cdn.example.com/logo.png', 'https://10.0.0.5/logo.png', '/\\evil.example/logo.png',
  ])('returns a stable refusal before any branding Prisma call: %s', async logoUrl => { const result = await updateBranding('event-1', { ...brandingSettings, logoUrl }); expect(result).toEqual({ ok: false, code: 'ERR_API_008', error: 'Event logo URL must be a site-relative path or a valid public HTTPS web address.' }); expect(mocks.eventFindUnique).not.toHaveBeenCalled(); expect(mocks.eventUpdate).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('normalizes every editable event link before saving', async () => {
    await updateEventDetails('event-1', {
      name: 'Cosmic',
      slug: 'cosmic-2027',
      description: null,
      startDate: new Date('2027-04-08T12:00:00.000Z'),
      endDate: new Date('2027-04-09T20:00:00.000Z'),
      status: 'DRAFT',
      eventFormat: 'IN_PERSON',
      eventType: 'CONFERENCE',
      timezone: 'America/New_York',
      bannerUrl: ' https://images.example.com/banner.png ',
      websiteUrl: 'https://example.com',
      xHandle: null,
      linkedinUrl: ' https://linkedin.example/company/conference-os ',
      hashtag: null,
      logoUrl: 'javascript:alert(1)',
    } as Parameters<typeof updateEventDetails>[1] & { logoUrl: string });
    await updateAiAgent('event-1', {
      agentEnabled: true,
      agentName: 'Aiden',
      agentContext: null,
      agentGreeting: null,
      agentAvatarUrl: 'https://images.example.com/agent.png',
      supportEmail: null,
    });
    await updateBranding('event-1', {
      logoUrl: ' https://images.example.com/logo.svg ',
      themePrimaryColor: null,
      themeAccentColor: null,
      themeDarkBg: null,
      themeFont: null,
      themeButtonStyle: null,
    });

    expect(mocks.eventUpdate.mock.calls[0]?.[0].data).toEqual(
      expect.objectContaining({
        bannerUrl: 'https://images.example.com/banner.png',
        websiteUrl: 'https://example.com/',
        linkedinUrl: 'https://linkedin.example/company/conference-os',
      })
    );
    expect(mocks.eventUpdate.mock.calls[0]?.[0].data).not.toHaveProperty('logoUrl');
    expect(mocks.eventUpdate.mock.calls[1]?.[0].data.agentAvatarUrl).toBe(
      'https://images.example.com/agent.png'
    );
    expect(mocks.eventUpdate.mock.calls[2]?.[0].data.logoUrl).toBe(
      'https://images.example.com/logo.svg'
    );
  });

  it('rejects an unsafe event link before Prisma is called', async () => {
    await expect(
      updateEventDetails('event-1', {
        name: 'Cosmic',
        slug: 'cosmic-2027',
        description: null,
        startDate: new Date('2027-04-08T12:00:00.000Z'),
        endDate: new Date('2027-04-09T20:00:00.000Z'),
        status: 'DRAFT',
        eventFormat: 'IN_PERSON',
        eventType: 'CONFERENCE',
        timezone: 'America/New_York',
        bannerUrl: 'javascript:alert(1)',
        websiteUrl: null,
        xHandle: null,
        linkedinUrl: null,
        hashtag: null,
      })
    ).rejects.toThrow(/must use HTTPS/);
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it('persists eventFormat, eventType, and timezone from event details', async () => {
    await updateEventDetails('event-1', {
      name: 'Cosmic',
      slug: 'cosmic-2027',
      description: null,
      startDate: new Date('2027-04-08T12:00:00.000Z'),
      endDate: new Date('2027-04-09T20:00:00.000Z'),
      status: 'PUBLISHED',
      eventFormat: 'HYBRID',
      eventType: 'DINNER',
      timezone: 'America/Los_Angeles',
      bannerUrl: null,
      websiteUrl: null,
      xHandle: null,
      linkedinUrl: null,
      hashtag: null,
    });

    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      data: expect.objectContaining({
        eventFormat: 'HYBRID',
        eventType: 'DINNER',
        timezone: 'America/Los_Angeles',
        status: 'PUBLISHED',
      }),
    });
  });

  it('rejects empty timezone before Prisma is called', async () => {
    await expect(
      updateEventDetails('event-1', {
        name: 'Cosmic',
        slug: 'cosmic-2027',
        description: null,
        startDate: new Date('2027-04-08T12:00:00.000Z'),
        endDate: new Date('2027-04-09T20:00:00.000Z'),
        status: 'DRAFT',
        eventFormat: 'IN_PERSON',
        eventType: 'CONFERENCE',
        timezone: '   ',
        bannerUrl: null,
        websiteUrl: null,
        xHandle: null,
        linkedinUrl: null,
        hashtag: null,
      })
    ).rejects.toThrow(/Timezone is required/);
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it('normalizes venue links and returns validation errors without writing', async () => {
    await expect(
      createVenue({
        ...venueInput,
        website: ' https://venue.example ',
        mapUrl: 'https://maps.example/venue',
        floorPlanUrl: ' https://venue.example/floor-one.png ',
      })
    ).resolves.toEqual({ success: true, venueId: 'venue-1' });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.venueCreate.mock.calls[0]?.[0].data).toEqual(
      expect.objectContaining({
        website: 'https://venue.example/',
        mapUrl: 'https://maps.example/venue',
        floorPlanUrl: 'https://venue.example/floor-one.png',
      })
    );

    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    const result = await updateVenue({
      id: 'venue-1',
      ...venueInput,
      mapUrl: 'data:text/html,unsafe',
    });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result).toEqual({
      success: false,
      error: 'Venue map URL must use HTTP or HTTPS.',
    });
    expect(mocks.venueUpdate).not.toHaveBeenCalled();
  });

  it('does not write a venue when site admin is denied', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const result = await createVenue(venueInput);
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.venueCreate).not.toHaveBeenCalled();
    expect(mocks.venueUpdate).not.toHaveBeenCalled();
  });

  it('preserves omitted venue URL fields during a partial update', async () => {
    await expect(
      updateVenue({
        id: 'venue-1',
        ...venueInput,
      })
    ).resolves.toEqual({ success: true });

    const data = mocks.venueUpdate.mock.calls[0]?.[0].data;
    expect(data).not.toHaveProperty('website');
    expect(data).not.toHaveProperty('mapUrl');
    expect(data).not.toHaveProperty('floorPlanUrl');
  });

  it('preserves RTMP transport URLs while normalizing virtual-session links', async () => {
    await createVirtualSession('session-1', {
      provider: 'CUSTOM_RTMP',
      joinUrl: ' https://watch.example/session ',
      streamUrl: ' rtmps://stream.example/live ',
      recordingUrl: 'https://recordings.example/session',
    });

    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      resource: 'session',
      id: 'session-1',
    });
    expect(mocks.virtualSessionCreate.mock.calls[0]?.[0].data).toEqual(
      expect.objectContaining({
        joinUrl: 'https://watch.example/session',
        streamUrl: 'rtmps://stream.example/live',
        recordingUrl: 'https://recordings.example/session',
      })
    );
  });

  it.each([
    ['unsafe join link', { joinUrl: 'javascript:alert(1)' }],
    ['HTTP ingest endpoint', { streamUrl: 'https://stream.example/live' }],
    ['hostless ingest endpoint', { streamUrl: 'rtmp://' }],
    ['opaque ingest endpoint', { streamUrl: 'rtmp:live' }],
    [
      'opaque credential-looking ingest endpoint',
      { streamUrl: 'rtmps:user:secret@stream.example.com/live' },
    ],
    ['private ingest endpoint', { streamUrl: 'rtmp://127.0.0.1/live' }],
    ['shorthand loopback ingest endpoint', { streamUrl: 'rtmp://127.1/live' }],
    ['abbreviated private ingest endpoint', { streamUrl: 'rtmp://192.168.1/live' }],
    ['octal loopback ingest endpoint', { streamUrl: 'rtmp://0177.1/live' }],
    ['hex loopback ingest endpoint', { streamUrl: 'rtmp://0x7f.1/live' }],
    [
      'oversized padded ingest endpoint',
      { streamUrl: `${' '.repeat(2_049)}rtmp://stream.example/live` },
    ],
    ['credential-bearing recording', { recordingUrl: 'https://user:secret@example.com' }],
  ])('rejects %s before reading or writing virtual-session data', async (_name, data) => {
    await expect(updateVirtualSession('virtual-1', data)).rejects.toThrow();
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.virtualSessionFindUnique).not.toHaveBeenCalled();
    expect(mocks.virtualSessionUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['hostless endpoint', 'rtmp://'],
    ['shorthand loopback endpoint', 'rtmp://127.1/live'],
    ['abbreviated private endpoint', 'rtmp://192.168.1/live'],
    ['octal loopback endpoint', 'rtmp://0177.1/live'],
    ['hex loopback endpoint', 'rtmp://0x7f.1/live'],
    ['oversized padded endpoint', `rtmp://stream.example/live${' '.repeat(2_049)}`],
  ])('rejects a %s before creating virtual-session data', async (_name, streamUrl) => {
    await expect(
      createVirtualSession('session-1', {
        provider: 'CUSTOM_RTMP',
        streamUrl,
      })
    ).rejects.toThrow();
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      resource: 'session',
      id: 'session-1',
    });
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
    expect(mocks.virtualSessionCreate).not.toHaveBeenCalled();
  });

  it('does not read or write when requireEventPermission denies createVirtualSession', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    await expect(
      createVirtualSession('session-1', { provider: 'CUSTOM_RTMP' }),
    ).rejects.toThrow('unauthorized');
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      resource: 'session',
      id: 'session-1',
    });
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
    expect(mocks.virtualSessionCreate).not.toHaveBeenCalled();
  });

  it('does not read or write when requireSiteAdmin denies updateVirtualSession', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    await expect(
      updateVirtualSession('virtual-1', { joinUrl: 'https://watch.example/session' }),
    ).rejects.toThrow('unauthorized');
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.virtualSessionFindUnique).not.toHaveBeenCalled();
    expect(mocks.virtualSessionUpdate).not.toHaveBeenCalled();
  });
it.each([{ valueBullets: null }, { valueBullets: [' ', 12, null, ' trimmed ', ...Array(8).fill('Value')] }])('uses the shared bullet normalization contract: %j', async ({ valueBullets }) => { const result = await updateEventJustificationConfig('event-1', { enabled: true, valueBullets: valueBullets as string[], roiHourlyRate: null, roiHoursSavedPerWeek: null, showRoiMath: false, showKnowledgeShare: false, receiptLine: null, introOverride: null, closingOverride: null }); expect(result).toEqual({ success: true }); expect(mocks.justification).toHaveBeenCalledTimes(1); expect(mocks.justification.mock.lastCall?.[0].update.valueBullets).toEqual(parseValueBullets(valueBullets));
});
it.each(['invalid', 'unknown'])('classifies travel without exposing internals: %s', async kind => { const { updateEventTravelContent } = await import('@/app/(admin)/organizer/events/[slug]/settings/actions/travel'); const { writeEventTravelContent } = await import('@/lib/event-page-config-write'); vi.mocked(writeEventTravelContent).mockReset().mockRejectedValueOnce(new Error('SENTINEL_INTERNAL_ERROR')); const call = updateEventTravelContent('event-1', { hotels: kind === 'invalid' ? [{ name: '' }] : [], transitInfo: null }); if (kind === 'unknown') await expect(call).rejects.toThrow('SENTINEL_INTERNAL_ERROR'); else await expect(call).resolves.toEqual({ ok: false, code: 'ERR_API_009', error: 'Travel settings were not saved. Give every hotel a name or remove its row.' }); expect(writeEventTravelContent).toHaveBeenCalledTimes(kind === 'invalid' ? 0 : 1); expect(mocks.revalidatePath).not.toHaveBeenCalled(); }); }); it.each([ () => updateBranding('event-1', brandingSettings), () => updateCfpConfig('event-1', { cfpOpen: true, cfpCloseDate: null, scholarshipOpen: false }),
  () => updatePolicies('event-1', { termsOfService: null, codeOfConduct: null, refundPolicy: null, privacyPolicy: null, photoPolicy: null, accessibilityPolicy: null }), () => updateEventTicketConfig('event-1', ticketSettings), () => updateEventVenue('event-1', null), ])('serializes only an acknowledgement at the server boundary %#', async save => { mocks.requireAdmin.mockResolvedValue('admin'); mocks.eventFindUnique.mockResolvedValue({ slug: 'conference', features: {} }); mocks.eventUpdate.mockResolvedValue({ id: 'event-1', slug: 'conference', accessPasswordHash: 'PRIVATE_HASH', customHeadScripts: 'PRIVATE_SCRIPT', otherField: 'PRIVATE_ROW' }); const serialized = JSON.stringify(await save()); expect(serialized).toBe('{"ok":true,"data":null}'); expect(serialized).not.toMatch(/PRIVATE_|accessPasswordHash|customHeadScripts|otherField/); }); it('emits the canonical AI registry code without raw data in the structured event', async () => { vi.resetAllMocks(); mocks.requireAdmin.mockResolvedValue('admin');
  const { createLogger } = await vi.importActual<typeof LoggerModule>('@/lib/logger'); const sink = vi.spyOn(console, 'error').mockImplementation(() => {}); mocks.log.mockImplementation(createLogger('event-settings-actions').error); mocks.eventUpdate.mockRejectedValue(Object.assign(new Error('PRIVATE_PROVIDER_SUBJECT'), { code: 'P1001' })); await updateAiAgent('event-1', aiSettings); const entry = JSON.parse(sink.mock.calls[0][0]); expect(entry).toMatchObject({ level: 'error', code: 'ERR_DB_001', scope: 'event-settings-actions', context: { stage: 'write', kind: 'Error', errorCode: 'P1001' } }); expect(entry).not.toHaveProperty('err'); expect(JSON.stringify(entry)).not.toMatch(/PRIVATE_|event-1/); sink.mockRestore(); }); it.each(['P2002', 'P2025'])('classifies definite AI write refusal %s without error-level logging', async code => { vi.resetAllMocks(); mocks.requireAdmin.mockResolvedValue('admin'); mocks.eventUpdate.mockRejectedValue(Object.assign(new Error('PRIVATE'), { code }));
  expect(await updateAiAgent('event-1', aiSettings)).toMatchObject({ ok: false, code: code === 'P2025' ? 'ERR_API_002' : 'ERR_API_006' }); expect(mocks.log).not.toHaveBeenCalled(); expect(mocks.revalidatePath).not.toHaveBeenCalled(); expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('AI settings save refused', { code: code === 'P2025' ? 'ERR_API_002' : 'ERR_API_006', kind: 'Error', errorCode: code }); }); it('returns a typed authorization refusal before justification publication', async () => { vi.clearAllMocks(); mocks.requireAdmin.mockRejectedValueOnce(appError('ERR_AUTH_002')); expect(await updateEventJustificationConfig('event-1', justificationSettings)).toEqual({ ok: false, code: 'ERR_AUTH_002', error: 'You do not have permission to perform this action' }); expect(mocks.justification).not.toHaveBeenCalled(); expect(mocks.eventFindUnique).not.toHaveBeenCalled(); expect(mocks.log).not.toHaveBeenCalled(); }); it('classifies Prisma validation as definitely not saved without an error event', async () => { vi.clearAllMocks(); mocks.requireAdmin.mockResolvedValue('admin'); mocks.eventUpdate.mockRejectedValueOnce(new Prisma.PrismaClientValidationError('PRIVATE', { clientVersion: 'fixture' }));
  expect(await updateAiAgent('event-1', aiSettings)).toEqual({ ok: false, code: 'ERR_API_001', error: 'Bad request' }); expect(mocks.log).not.toHaveBeenCalled(); expect(mocks.revalidatePath).not.toHaveBeenCalled(); });
