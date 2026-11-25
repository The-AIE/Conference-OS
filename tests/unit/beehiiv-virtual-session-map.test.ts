/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCreateBeehiivWebinarInput,
  formatBeehiivVirtualSessionMapError,
  mapBeehiivWebinarToVirtualSessionFields,
  mergeBeehiivFieldsWithOverrides,
} from '@/lib/esp/beehiiv-virtual-session-map';
import type { BeehiivWebinar } from '@/lib/esp/beehiiv-webinars';

const SECRET = 'bh_secret_must_never_appear';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  sessionFindUnique: vi.fn(),
  virtualSessionCreate: vi.fn(),
  virtualSessionUpdate: vi.fn(),
  createWebinar: vi.fn(),
  getWebinar: vi.fn(),
  listWebinars: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
  requireSiteAdmin: () => mocks.requireAdmin(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    session: { findUnique: mocks.sessionFindUnique },
    virtualSession: {
      create: mocks.virtualSessionCreate,
      update: mocks.virtualSessionUpdate,
    },
  },
}));

vi.mock('@/lib/esp/beehiiv-webinars', async () => {
  const actual = await vi.importActual<
    // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
    typeof import('@/lib/esp/beehiiv-webinars')
  >('@/lib/esp/beehiiv-webinars');
  return {
    ...actual,
    createBeehiivWebinarsClient: () => ({
      createWebinar: mocks.createWebinar,
      getWebinar: mocks.getWebinar,
      listWebinars: mocks.listWebinars,
    }),
  };
});

import {
  createBeehiivWebinarForSession,
  linkBeehiivWebinarToSession,
} from '@/app/(admin)/organizer/events/[slug]/virtual/actions';

describe('mapBeehiivWebinarToVirtualSessionFields (#468)', () => {
  it('maps id and URLs from a full webinar DTO', () => {
    const webinar: BeehiivWebinar = {
      id: 'web_abc',
      name: 'Keynote',
      registrationUrl: 'https://beehiiv.example/register/web_abc',
      joinUrl: 'https://beehiiv.example/live/web_abc',
      recordingUrl: 'https://beehiiv.example/replay/web_abc',
      raw: { host_url: 'https://beehiiv.example/host/web_abc' },
    };

    expect(mapBeehiivWebinarToVirtualSessionFields(webinar)).toEqual({
      externalId: 'web_abc',
      registrationUrl: 'https://beehiiv.example/register/web_abc',
      joinUrl: 'https://beehiiv.example/live/web_abc',
      hostUrl: 'https://beehiiv.example/host/web_abc',
      recordingUrl: 'https://beehiiv.example/replay/web_abc',
    });
  });

  it('falls joinUrl back to registrationUrl when live URL is absent', () => {
    const fields = mapBeehiivWebinarToVirtualSessionFields({
      id: 'web_1',
      name: 'Session',
      registrationUrl: 'https://beehiiv.example/page',
    });
    expect(fields.joinUrl).toBe('https://beehiiv.example/page');
    expect(fields.hostUrl).toBeNull();
    expect(fields.recordingUrl).toBeNull();
  });

  it('returns null URL fields when the API only returns an id', () => {
    expect(
      mapBeehiivWebinarToVirtualSessionFields({
        id: 'web_only_id',
        name: 'Untitled',
      }),
    ).toEqual({
      externalId: 'web_only_id',
      registrationUrl: null,
      joinUrl: null,
      hostUrl: null,
      recordingUrl: null,
    });
  });
});

describe('mergeBeehiivFieldsWithOverrides', () => {
  const fromApi = {
    externalId: 'web_1',
    registrationUrl: 'https://api.example/reg',
    joinUrl: 'https://api.example/join',
    hostUrl: null as string | null,
    recordingUrl: null as string | null,
  };

  it('keeps API values when overrides are omitted', () => {
    expect(mergeBeehiivFieldsWithOverrides(fromApi)).toEqual(fromApi);
  });

  it('lets non-empty organizer overrides win', () => {
    expect(
      mergeBeehiivFieldsWithOverrides(fromApi, {
        registrationUrl: 'https://manual.example/reg',
        joinUrl: '  ',
        hostUrl: 'https://manual.example/host',
      }),
    ).toEqual({
      externalId: 'web_1',
      registrationUrl: 'https://manual.example/reg',
      joinUrl: 'https://api.example/join',
      hostUrl: 'https://manual.example/host',
      recordingUrl: null,
    });
  });
});

describe('buildCreateBeehiivWebinarInput', () => {
  it('builds name, description, and ISO start/end from a session', () => {
    const input = buildCreateBeehiivWebinarInput({
      title: '  Opening Keynote  ',
      description: ' Welcome ',
      startTime: new Date('2027-04-08T15:00:00.000Z'),
      endTime: '2027-04-08T16:00:00.000Z',
    });
    expect(input).toEqual({
      name: 'Opening Keynote',
      description: 'Welcome',
      startsAt: '2027-04-08T15:00:00.000Z',
      endsAt: '2027-04-08T16:00:00.000Z',
    });
  });

  it('falls back to Untitled session when title is blank', () => {
    expect(
      buildCreateBeehiivWebinarInput({
        title: '   ',
        startTime: new Date('2027-01-01T00:00:00.000Z'),
      }).name,
    ).toBe('Untitled session');
  });
});

describe('formatBeehiivVirtualSessionMapError', () => {
  it('never echoes secrets and covers each status', () => {
    const messages = [
      formatBeehiivVirtualSessionMapError({
        status: 'not_configured',
        message: `missing key ${SECRET}`,
      }),
      formatBeehiivVirtualSessionMapError({
        status: 'not_supported',
        operation: 'create_webinar',
        message: 'nope',
      }),
      formatBeehiivVirtualSessionMapError({
        status: 'error',
        message: 'Beehiiv rejected the deployment API key (unauthorized).',
      }),
    ];
    for (const msg of messages) {
      expect(msg.length).toBeGreaterThan(10);
      expect(msg).not.toContain(SECRET);
    }
    expect(messages[0]).toMatch(/not configured/i);
    expect(messages[1]).toMatch(/manual/i);
    expect(messages[2]).toMatch(/unauthorized|API key/i);
  });
});

describe('create/link server actions with mocked Beehiiv client (#468)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
  });

  it('creates a webinar and upserts VirtualSession with mapped fields', async () => {
    mocks.sessionFindUnique.mockResolvedValue({
      id: 'session-1',
      title: 'AI Keynote',
      description: 'Talk',
      startTime: new Date('2027-04-08T15:00:00.000Z'),
      endTime: new Date('2027-04-08T16:00:00.000Z'),
      virtualSession: null,
      event: { slug: 'example-conf-2027' },
    });
    mocks.createWebinar.mockResolvedValue({
      status: 'ok',
      data: {
        id: 'web_new',
        name: 'AI Keynote',
        registrationUrl: 'https://beehiiv.example/reg',
        joinUrl: 'https://beehiiv.example/live',
      },
    });
    mocks.virtualSessionCreate.mockResolvedValue({
      id: 'vs-1',
      externalId: 'web_new',
      registrationUrl: 'https://beehiiv.example/reg/',
      joinUrl: 'https://beehiiv.example/live/',
      hostUrl: null,
      recordingUrl: null,
    });

    const result = await createBeehiivWebinarForSession('session-1');

    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      resource: 'session',
      id: 'session-1',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.fields.externalId).toBe('web_new');
    expect(result.virtualSessionId).toBe('vs-1');
    expect(mocks.createWebinar).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'AI Keynote',
        description: 'Talk',
        startsAt: '2027-04-08T15:00:00.000Z',
      }),
    );
    expect(mocks.virtualSessionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sessionId: 'session-1',
        provider: 'BEEHIIV',
        externalId: 'web_new',
      }),
    });
  });

  it('returns not_supported without writing when create is unavailable', async () => {
    mocks.sessionFindUnique.mockResolvedValue({
      id: 'session-1',
      title: 'Talk',
      description: null,
      startTime: new Date(),
      endTime: new Date(),
      virtualSession: null,
      event: { slug: 'example-conf' },
    });
    mocks.createWebinar.mockResolvedValue({
      status: 'not_supported',
      operation: 'create_webinar',
      message: 'Not in public API',
    });

    const result = await createBeehiivWebinarForSession('session-1');
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.code).toBe('not_supported');
    expect(result.error).toMatch(/manual/i);
    expect(mocks.virtualSessionCreate).not.toHaveBeenCalled();
  });

  it('links an existing webinar id and updates VirtualSession', async () => {
    mocks.sessionFindUnique.mockResolvedValue({
      id: 'session-2',
      title: 'Workshop',
      description: null,
      startTime: new Date(),
      endTime: new Date(),
      virtualSession: {
        id: 'vs-existing',
        registrationUrl: null,
        joinUrl: null,
        hostUrl: null,
        recordingUrl: null,
      },
      event: { slug: 'example-conf' },
    });
    mocks.getWebinar.mockResolvedValue({
      status: 'ok',
      data: {
        id: 'web_linked',
        name: 'Workshop',
        registrationUrl: 'https://beehiiv.example/w',
      },
    });
    mocks.virtualSessionUpdate.mockResolvedValue({
      id: 'vs-existing',
      externalId: 'web_linked',
      registrationUrl: 'https://beehiiv.example/w/',
      joinUrl: 'https://beehiiv.example/w/',
      hostUrl: null,
      recordingUrl: null,
    });

    const result = await linkBeehiivWebinarToSession(
      'session-2',
      '  web_linked  ',
    );
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      resource: 'session',
      id: 'session-2',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.fields.externalId).toBe('web_linked');
    expect(mocks.virtualSessionUpdate).toHaveBeenCalledWith({
      where: { id: 'vs-existing' },
      data: expect.objectContaining({
        provider: 'BEEHIIV',
        externalId: 'web_linked',
      }),
    });
  });

  it('stores externalId when get is not_supported so manual URLs can finish', async () => {
    mocks.sessionFindUnique.mockResolvedValue({
      id: 'session-3',
      title: 'Talk',
      description: null,
      startTime: new Date(),
      endTime: new Date(),
      virtualSession: null,
      event: { slug: 'example-conf' },
    });
    mocks.getWebinar.mockResolvedValue({
      status: 'not_supported',
      operation: 'get_webinar',
      message: 'Not in public API',
    });
    mocks.virtualSessionCreate.mockResolvedValue({
      id: 'vs-3',
      externalId: 'web_manual',
      registrationUrl: null,
      joinUrl: null,
      hostUrl: null,
      recordingUrl: null,
    });

    const result = await linkBeehiivWebinarToSession(
      'session-3',
      'web_manual',
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.fields.externalId).toBe('web_manual');
    expect(result.message).toMatch(/manual/i);
    expect(mocks.virtualSessionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        externalId: 'web_manual',
        provider: 'BEEHIIV',
      }),
    });
  });

  it('validates empty webinar id', async () => {
    const result = await linkBeehiivWebinarToSession('session-x', '   ');
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.code).toBe('validation');
    expect(mocks.getWebinar).not.toHaveBeenCalled();
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
  });

  it('does not read or write when requireEventPermission denies create', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    const result = await createBeehiivWebinarForSession('session-1');
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      resource: 'session',
      id: 'session-1',
    });
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
    expect(mocks.virtualSessionCreate).not.toHaveBeenCalled();
    expect(mocks.createWebinar).not.toHaveBeenCalled();
  });

  it('does not read or write when requireEventPermission denies link', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    const result = await linkBeehiivWebinarToSession('session-2', 'web_linked');
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      resource: 'session',
      id: 'session-2',
    });
    expect(mocks.sessionFindUnique).not.toHaveBeenCalled();
    expect(mocks.virtualSessionUpdate).not.toHaveBeenCalled();
    expect(mocks.getWebinar).not.toHaveBeenCalled();
  });
});
