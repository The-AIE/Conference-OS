/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const WRITE_OPS = new Set([
  'create',
  'createMany',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'upsert',
]);

const state = vi.hoisted(() => {
  const calls: { model: string; op: string; args: unknown[] }[] = [];
  const handlers: Record<string, Record<string, (...args: any[]) => unknown>> = {};
  const prisma = new Proxy(
    {},
    {
      get(_target, model) {
        if (typeof model !== 'string') return undefined;
        return new Proxy(
          {},
          {
            get(_nested, op) {
              if (typeof op !== 'string') return undefined;
              return (...args: unknown[]) => {
                calls.push({ model, op, args });
                const handler = handlers[model]?.[op];
                if (!handler) {
                  throw new Error(`unexpected prisma.${model}.${op}`);
                }
                return handler(...args);
              };
            },
          }
        );
      },
    }
  );
  return {
    calls,
    handlers,
    prisma,
    assertPublicActionRateLimit: vi.fn(),
    assertNotBot: vi.fn(),
    assertNotDemoEvent: vi.fn(),
    isVirtualLinkOnlyMode: vi.fn(),
    recordVirtualRegistrationActivity: vi.fn(),
    enqueueBeehiivRegistrantPush: vi.fn(),
  };
});

vi.mock('@/lib/db', () => ({ prisma: state.prisma }));
vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: state.assertPublicActionRateLimit,
}));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: state.assertNotBot }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: state.assertNotDemoEvent,
  DemoModeMutationError: class DemoModeMutationError extends Error {},
}));
vi.mock('@/lib/virtual-link-only', () => ({
  isVirtualLinkOnlyMode: state.isVirtualLinkOnlyMode,
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordVirtualRegistrationActivity: state.recordVirtualRegistrationActivity,
}));
vi.mock('@/lib/esp/webinar-registrant-dispatch', () => ({
  enqueueBeehiivRegistrantPush: state.enqueueBeehiivRegistrantPush,
}));

import {
  getVirtualSessionStatus,
  registerForVirtualSession,
} from '../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/actions';

const HOST = 'host-secret@example.com';
const EMAIL = 'ada@example.com';

function resetHandlers() {
  state.calls.length = 0;
  for (const key of Object.keys(state.handlers)) delete state.handlers[key];
}

beforeEach(() => {
  resetHandlers();
  vi.clearAllMocks();
  state.assertPublicActionRateLimit.mockResolvedValue({ ok: true });
  state.assertNotBot.mockResolvedValue({ ok: true });
  state.assertNotDemoEvent.mockResolvedValue(undefined);
  state.isVirtualLinkOnlyMode.mockReturnValue(false);
  state.recordVirtualRegistrationActivity.mockResolvedValue({ ok: true });
  state.enqueueBeehiivRegistrantPush.mockResolvedValue(true);
});

describe('registerForVirtualSession public allowlist', () => {
  it('returns only success, message, and registrationId from the create path', async () => {
    state.handlers.virtualSession = {
      findUnique: () => ({
        session: {
          eventId: 'evt-1',
          event: { features: { virtual_link_only: false } },
        },
      }),
    };
    state.handlers.virtualRegistration = {
      findFirst: () => null,
      create: () => ({
        id: 'reg-1',
        email: EMAIL,
        firstName: 'Ada',
        lastName: 'Lovelace',
        espSynced: false,
        externalId: null,
        virtualSession: {
          session: {
            eventId: 'evt-1',
            title: 'Opening keynote',
            hostEmail: HOST,
            event: { id: 'evt-1', hostEmail: HOST },
          },
        },
      }),
    };

    const result = await registerForVirtualSession('vs-1', {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: EMAIL,
      organization: 'Analytical Engines',
    });

    expect(Object.keys(result).sort()).toEqual([
      'message',
      'registrationId',
      'success',
    ]);
    expect(result).toEqual({
      success: true,
      message: 'Successfully registered for this session',
      registrationId: 'reg-1',
    });
    const encoded = JSON.stringify(result);
    expect(encoded).not.toContain(EMAIL);
    expect(encoded).not.toContain(HOST);

    const writes = state.calls.filter((call) => WRITE_OPS.has(call.op));
    expect(writes.map((call) => `${call.model}.${call.op}`)).toEqual([
      'virtualRegistration.create',
    ]);
    expect(writes[0]?.args[0]).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ email: EMAIL }),
      })
    );
    expect(state.recordVirtualRegistrationActivity).toHaveBeenCalledTimes(1);
    expect(state.recordVirtualRegistrationActivity).toHaveBeenCalledWith(
      expect.objectContaining({ virtualRegistrationId: 'reg-1' })
    );
    for (const call of state.recordVirtualRegistrationActivity.mock.calls) {
      expect(call[0].virtualRegistrationId).toBe('reg-1');
    }
    expect(state.assertPublicActionRateLimit).toHaveBeenCalledWith(
      'public:virtual-register',
      'publicForm'
    );
    expect(state.assertNotBot).toHaveBeenCalledTimes(1);
  });
});

describe('getVirtualSessionStatus public allowlist', () => {
  it('returns only the public status fields and does not write', async () => {
    state.handlers.virtualSession = {
      findUnique: () => ({
        id: 'vs-1',
        status: 'LIVE',
        attendeeCount: 4,
        peakConcurrent: 3,
        avgWatchTime: 120,
        hostEmail: HOST,
      }),
    };

    const result = await getVirtualSessionStatus('vs-1');

    expect(Object.keys(result).sort()).toEqual([
      'attendeeCount',
      'avgWatchTime',
      'peakConcurrent',
      'status',
      'success',
    ]);
    expect(result).toEqual({
      success: true,
      status: 'LIVE',
      attendeeCount: 4,
      peakConcurrent: 3,
      avgWatchTime: 120,
    });
    expect(JSON.stringify(result)).not.toContain(HOST);
    expect(state.calls.filter((call) => WRITE_OPS.has(call.op))).toEqual([]);
    expect(state.calls.map((call) => `${call.model}.${call.op}`)).toEqual([
      'virtualSession.findUnique',
    ]);
    expect(state.assertPublicActionRateLimit).toHaveBeenCalledWith(
      'public:virtual-status',
      'publicForm'
    );
  });

  it('does not read the session when the rate limit denies the request', async () => {
    state.assertPublicActionRateLimit.mockResolvedValue({
      ok: false,
      error: 'limited',
    });

    const result = await getVirtualSessionStatus('vs-1');

    expect(result).toEqual({ success: false, error: 'limited' });
    expect(state.calls).toEqual([]);
    expect(state.assertPublicActionRateLimit).toHaveBeenCalledWith(
      'public:virtual-status',
      'publicForm'
    );
  });

  it('is marked public for the virtual session page rate limits', () => {
    const source = readFileSync(
      join(
        process.cwd(),
        'src/app/(public)/events/[eventSlug]/virtual/[sessionId]/actions.ts'
      ),
      'utf8'
    );
    const registerMarker = source
      .slice(0, source.indexOf('export async function registerForVirtualSession'))
      .split('\n')
      .at(-2);
    const statusMarker = source
      .slice(0, source.indexOf('export async function getVirtualSessionStatus'))
      .split('\n')
      .at(-2);
    expect(registerMarker).toBe(
      '// server-action-guard: public — public virtual session page /events/[eventSlug]/virtual/[sessionId] calls assertPublicActionRateLimit public:virtual-register and assertNotBot'
    );
    expect(statusMarker).toBe(
      '// server-action-guard: public — public virtual session page /events/[eventSlug]/virtual/[sessionId] calls assertPublicActionRateLimit public:virtual-status'
    );
  });
});
