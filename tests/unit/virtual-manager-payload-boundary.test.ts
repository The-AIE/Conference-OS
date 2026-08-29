/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdminOrDemoEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  renderManager: vi.fn(),
  isVirtualLinkOnlyMode: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdminOrDemoEvent: mocks.requireAdminOrDemoEvent,
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

vi.mock('@/lib/esp/beehiiv-webinars', () => ({
  getBeehiivWebinarsEnvStatus: () => 'not_configured',
  isBeehiivWebinarOperationSupported: () => false,
  isBeehiivWebinarsConfigured: () => false,
}));

vi.mock('@/lib/virtual-link-only', () => ({
  isVirtualLinkOnlyMode: mocks.isVirtualLinkOnlyMode,
}));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/virtual/virtual-manager',
  () => ({
    default: (props: unknown) => {
      mocks.renderManager(props);
      return createElement('div', { 'data-testid': 'virtual-manager' });
    },
  })
);

import VirtualPage from '../../src/app/(admin)/organizer/events/[slug]/virtual/page';
import {
  toVirtualManagerEvent,
  VIRTUAL_MANAGER_EVENT_SELECT,
  type VirtualManagerEventSource,
} from '../../src/app/(admin)/organizer/events/[slug]/virtual/virtual-manager-types';

const OMITTED_VALUE = 'boundary-test-value-that-must-not-cross';

function makeSelectedEvent(): VirtualManagerEventSource {
  return {
    id: 'event-1',
    name: 'Virtual Summit',
    slug: 'virtual-summit',
    features: { virtual_link_only: true },
    sessions: [
      {
        id: 'session-1',
        title: 'Opening session',
        speakerName: 'Ada Example',
        startTime: new Date('2026-09-15T13:00:00.000Z'),
        endTime: new Date('2026-09-15T14:00:00.000Z'),
        isPublished: false,
        virtualSession: {
          id: 'virtual-1',
          provider: 'BEEHIIV',
          externalId: 'webinar-1',
          joinUrl: 'https://join.example.test/room',
          hostUrl: 'https://host.example.test/room',
          registrationUrl: 'https://register.example.test/room',
          streamKey: 'editable-stream-key-test-value',
          streamUrl: 'https://stream.example.test/live',
          youtubeVideoId: 'video-1',
          youtubeStreamKey: 'editable-youtube-key-test-value',
          recordingUrl: null,
          status: 'SCHEDULED',
          attendeeCount: 12,
          peakConcurrent: 9,
          avgWatchTime: 1800,
          updatedAt: new Date('2026-09-01T12:00:00.000Z'),
        },
      },
    ],
  };
}

function makeOverbroadDatabaseResult(): VirtualManagerEventSource {
  const selected = makeSelectedEvent();
  return {
    ...selected,
    webinarApiKey: OMITTED_VALUE,
    accessPasswordHash: OMITTED_VALUE,
    customHeadScripts: OMITTED_VALUE,
    agentContext: OMITTED_VALUE,
    description: OMITTED_VALUE,
    startDate: new Date('2026-09-15T00:00:00.000Z'),
    futureUnlistedEventScalar: OMITTED_VALUE,
    sessions: selected.sessions.map((session) => ({
      ...session,
      description: OMITTED_VALUE,
      room: { name: OMITTED_VALUE },
      track: { name: OMITTED_VALUE },
      createdAt: new Date('2026-08-01T00:00:00.000Z'),
      virtualSession: session.virtualSession
        ? {
            ...session.virtualSession,
            sessionId: session.id,
            createdAt: new Date('2026-08-01T00:00:00.000Z'),
            futureUnlistedVirtualScalar: OMITTED_VALUE,
          }
        : null,
    })),
  } as unknown as VirtualManagerEventSource;
}

describe('virtual manager client payload boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdminOrDemoEvent.mockResolvedValue({ mode: 'admin' });
    mocks.eventFindUnique.mockResolvedValue(makeOverbroadDatabaseResult());
    mocks.isVirtualLinkOnlyMode.mockReturnValue(true);
  });

  it('uses an exact Prisma allowlist instead of selecting Event rows wholesale', () => {
    expect(Object.keys(VIRTUAL_MANAGER_EVENT_SELECT).sort()).toEqual([
      'features',
      'id',
      'name',
      'sessions',
      'slug',
    ]);
    expect(
      Object.keys(VIRTUAL_MANAGER_EVENT_SELECT.sessions.select).sort()
    ).toEqual([
      'endTime',
      'id',
      'isPublished',
      'speakerName',
      'startTime',
      'title',
      'virtualSession',
    ]);
    expect(
      Object.keys(
        VIRTUAL_MANAGER_EVENT_SELECT.sessions.select.virtualSession.select
      ).sort()
    ).toEqual([
      'attendeeCount',
      'avgWatchTime',
      'externalId',
      'hostUrl',
      'id',
      'joinUrl',
      'peakConcurrent',
      'provider',
      'recordingUrl',
      'registrationUrl',
      'status',
      'streamKey',
      'streamUrl',
      'updatedAt',
      'youtubeStreamKey',
      'youtubeVideoId',
    ]);

    for (const forbidden of [
      'webinarApiKey',
      'accessPasswordHash',
      'customHeadScripts',
      'agentContext',
    ]) {
      expect(VIRTUAL_MANAGER_EVENT_SELECT).not.toHaveProperty(forbidden);
    }
  });

  it('projects only client-consumed fields even if an overbroad mock returns extras', () => {
    const payload = toVirtualManagerEvent(makeOverbroadDatabaseResult());

    expect(Object.keys(payload).sort()).toEqual(['id', 'sessions', 'slug']);
    expect(Object.keys(payload.sessions[0]!).sort()).toEqual([
      'endTime',
      'id',
      'isPublished',
      'speakerName',
      'startTime',
      'title',
      'virtualSession',
    ]);
    expect(Object.keys(payload.sessions[0]!.virtualSession!).sort()).toEqual([
      'attendeeCount',
      'avgWatchTime',
      'externalId',
      'hostUrl',
      'id',
      'joinUrl',
      'peakConcurrent',
      'provider',
      'recordingUrl',
      'registrationUrl',
      'status',
      'streamKey',
      'streamUrl',
      'updatedAt',
      'youtubeStreamKey',
      'youtubeVideoId',
    ]);
    expect(payload.sessions[0]!.startTime).toBe(
      '2026-09-15T13:00:00.000Z'
    );
    expect(payload.sessions[0]!.virtualSession!.updatedAt).toBe(
      '2026-09-01T12:00:00.000Z'
    );
    expect(JSON.stringify(payload)).not.toContain(OMITTED_VALUE);
  });

  it('authorizes before the selected query and passes only the projected DTO', async () => {
    const markup = renderToStaticMarkup(
      await VirtualPage({
        params: Promise.resolve({ slug: 'virtual-summit' }),
      })
    );

    expect(mocks.requireAdminOrDemoEvent).toHaveBeenCalledWith(
      'virtual-summit'
    );
    expect(
      mocks.requireAdminOrDemoEvent.mock.invocationCallOrder[0]
    ).toBeLessThan(mocks.eventFindUnique.mock.invocationCallOrder[0]!);
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: 'virtual-summit' },
      select: VIRTUAL_MANAGER_EVENT_SELECT,
    });
    expect(mocks.isVirtualLinkOnlyMode).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'event-1',
        features: { virtual_link_only: true },
      })
    );

    const managerProps = mocks.renderManager.mock.calls[0]![0] as {
      event: unknown;
      linkOnly: boolean;
    };
    expect(managerProps.event).toEqual(
      toVirtualManagerEvent(makeSelectedEvent())
    );
    expect(JSON.stringify(managerProps.event)).not.toContain(OMITTED_VALUE);
    expect(managerProps.linkOnly).toBe(true);
    expect(markup).toContain('Virtual Summit');
  });

  it('does not query when authorization rejects', async () => {
    mocks.requireAdminOrDemoEvent.mockRejectedValueOnce(
      new Error('Unauthorized')
    );

    await expect(
      VirtualPage({
        params: Promise.resolve({ slug: 'virtual-summit' }),
      })
    ).rejects.toThrow('Unauthorized');
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.renderManager).not.toHaveBeenCalled();
  });

  it('returns not-found without rendering client props when the event is absent', async () => {
    mocks.eventFindUnique.mockResolvedValueOnce(null);

    await expect(
      VirtualPage({
        params: Promise.resolve({ slug: 'missing' }),
      })
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.renderManager).not.toHaveBeenCalled();
  });
});
