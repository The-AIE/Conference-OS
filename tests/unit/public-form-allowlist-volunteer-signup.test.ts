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
    assertNotDemoEventBySlug: vi.fn(),
    getCurrentUser: vi.fn(),
    revalidatePath: vi.fn(),
    recordRecordingPhotoRelease: vi.fn(),
  };
});

vi.mock('@/lib/db', () => ({ prisma: state.prisma }));
vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: state.assertPublicActionRateLimit,
}));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: state.assertNotBot }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: state.getCurrentUser }));
vi.mock('@/lib/demo-mode-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/demo-mode-guard')>();
  return {
    ...actual,
    assertNotDemoEventBySlug: state.assertNotDemoEventBySlug,
  };
});
vi.mock('next/cache', () => ({ revalidatePath: state.revalidatePath }));
vi.mock('@/lib/recording-release-consent', () => ({
  recordRecordingPhotoRelease: state.recordRecordingPhotoRelease,
}));

import { submitVolunteerSignup } from '../../src/app/(public)/events/[eventSlug]/volunteers/actions';

const EMAIL = 'ada@example.com';
const SUPERVISOR = 'boss@example.com';

beforeEach(() => {
  state.calls.length = 0;
  for (const key of Object.keys(state.handlers)) delete state.handlers[key];
  vi.clearAllMocks();
  state.assertPublicActionRateLimit.mockResolvedValue({ ok: true });
  state.assertNotBot.mockResolvedValue({ ok: true });
  state.assertNotDemoEventBySlug.mockResolvedValue(undefined);
  state.getCurrentUser.mockResolvedValue({ id: 'user_clerk' });
  state.recordRecordingPhotoRelease.mockResolvedValue({ id: 'consent_1' });
  state.handlers.event = {
    findUnique: () => ({
      id: 'event_1',
      slug: 'acme-2027',
      name: 'Acme 2027',
    }),
  };
  state.handlers.volunteerNeed = {
    findFirst: () => ({
      id: 'need_1',
      eventId: 'event_1',
      slotsNeeded: 2,
      title: 'Registration desk',
      supervisorEmail: SUPERVISOR,
      signups: [],
    }),
  };
  state.handlers.volunteerSignup = {
    findFirst: () => null,
    create: (args: { data: { email: string } }) => ({
      id: 'signup_1',
      email: args.data.email,
      supervisorEmail: SUPERVISOR,
    }),
  };
});

describe('submitVolunteerSignup public allowlist', () => {
  it('returns only success and id for the caller signup', async () => {
    const result = await submitVolunteerSignup('acme-2027', {
      needId: 'need_1',
      name: 'Ada Lovelace',
      email: EMAIL,
      phone: '555-0100',
      notes: 'Mornings',
      recordingRelease: true,
    });

    expect(Object.keys(result).sort()).toEqual(['id', 'success']);
    expect(result).toEqual({ success: true, id: 'signup_1' });
    expect(JSON.stringify(result)).not.toContain(SUPERVISOR);
    expect(JSON.stringify(result)).not.toContain(EMAIL);

    const writes = state.calls.filter((call) => WRITE_OPS.has(call.op));
    expect(writes.map((call) => `${call.model}.${call.op}`)).toEqual([
      'volunteerSignup.create',
    ]);
    expect(writes[0]?.args[0]).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ email: EMAIL }),
      })
    );

    expect(state.recordRecordingPhotoRelease).toHaveBeenCalledTimes(1);
    expect(state.recordRecordingPhotoRelease).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        subjectId: 'signup_1',
        attendeeEmail: EMAIL,
        eventId: 'event_1',
      })
    );
    expect(state.recordRecordingPhotoRelease.mock.calls[0]?.[1].subjectId).toBe(
      'signup_1'
    );
    expect(JSON.stringify(state.recordRecordingPhotoRelease.mock.calls)).not.toContain(
      SUPERVISOR
    );
    expect(state.assertPublicActionRateLimit).toHaveBeenCalledWith(
      'public:volunteer-signup',
      'publicForm'
    );
  });

  it('is marked public for the volunteers page signup', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/app/(public)/events/[eventSlug]/volunteers/actions.ts'),
      'utf8'
    );
    const marker = source
      .slice(0, source.indexOf('export async function submitVolunteerSignup'))
      .split('\n')
      .at(-2);
    expect(marker).toBe(
      '// server-action-guard: public — /events/[eventSlug]/volunteers signup calls assertPublicActionRateLimit public:volunteer-signup and assertNotBot'
    );
  });
});
