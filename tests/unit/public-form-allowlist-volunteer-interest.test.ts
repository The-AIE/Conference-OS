/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  assertPublicActionRateLimit: vi.fn(),
  assertNotBot: vi.fn(),
  resolvePublicEventAccess: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  cookies: vi.fn(),
  cookieGet: vi.fn(),
  revalidatePath: vi.fn(),
  submitVolunteerApplication: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: state.assertPublicActionRateLimit,
}));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: state.assertNotBot }));
vi.mock('@/lib/public-event-access', () => ({
  resolvePublicEventAccess: state.resolvePublicEventAccess,
}));
vi.mock('@/lib/demo-mode-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/demo-mode-guard')>();
  return {
    ...actual,
    assertNotDemoEvent: state.assertNotDemoEvent,
  };
});
vi.mock('next/headers', () => ({
  cookies: state.cookies,
}));
vi.mock('next/cache', () => ({
  revalidatePath: state.revalidatePath,
}));
vi.mock('@/lib/volunteer-program-service', () => ({
  submitVolunteerApplication: state.submitVolunteerApplication,
}));
vi.mock('@/lib/db', () => ({
  prisma: {},
}));

import { submitVolunteerInterestAction } from '../../src/app/(public)/events/[eventSlug]/volunteers/program-actions';

const ACCESS_EVENT_ID = 'event_server';
const CLIENT_EVENT_ID = 'client-supplied-event';

beforeEach(() => {
  vi.clearAllMocks();
  state.assertPublicActionRateLimit.mockResolvedValue({ ok: true });
  state.assertNotBot.mockResolvedValue({ ok: true });
  state.cookies.mockResolvedValue({ get: state.cookieGet });
  state.cookieGet.mockReturnValue({ value: 'unlock-token' });
  state.resolvePublicEventAccess.mockResolvedValue({
    ok: true,
    event: {
      id: ACCESS_EVENT_ID,
      slug: 'summit',
      visibility: 'PUBLIC',
      accessPasswordHash: null,
    },
  });
  state.assertNotDemoEvent.mockResolvedValue(undefined);
  state.submitVolunteerApplication.mockResolvedValue({
    ok: true,
    value: { status: 'accepted', email: 'ada@example.com' },
  });
});

describe('submitVolunteerInterestAction public allowlist', () => {
  it('returns only the accepted status and uses the access event id', async () => {
    const result = await submitVolunteerInterestAction('summit', {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: null,
      interests: ['check-in'],
      availability: 'Mornings',
      eventId: CLIENT_EVENT_ID,
    });

    expect(result).toEqual({ ok: true, value: { status: 'accepted' } });
    expect(Object.keys(result).sort()).toEqual(['ok', 'value']);
    if (result.ok) {
      expect(Object.keys(result.value).sort()).toEqual(['status']);
    }
    expect(JSON.stringify(result)).not.toContain('ada@example.com');
    expect(state.submitVolunteerApplication).toHaveBeenCalledTimes(1);
    expect(state.submitVolunteerApplication.mock.calls[0]?.[0]).toBe(ACCESS_EVENT_ID);
    expect(state.submitVolunteerApplication.mock.calls[0]?.[0]).not.toBe(
      CLIENT_EVENT_ID
    );
    expect(state.assertPublicActionRateLimit).toHaveBeenCalledWith(
      'public:volunteer-interest',
      'publicForm'
    );
    expect(state.assertNotBot).toHaveBeenCalledTimes(1);
    expect(state.resolvePublicEventAccess).toHaveBeenCalledWith(
      'summit',
      'unlock-token'
    );
  });

  it('is marked public for the volunteers interest form', () => {
    const source = readFileSync(
      join(
        process.cwd(),
        'src/app/(public)/events/[eventSlug]/volunteers/program-actions.ts'
      ),
      'utf8'
    );
    const marker = source
      .slice(0, source.indexOf('export async function submitVolunteerInterestAction'))
      .split('\n')
      .at(-2);
    expect(marker).toBe(
      '// server-action-guard: public — /events/[eventSlug]/volunteers interest calls assertPublicActionRateLimit public:volunteer-interest, assertNotBot, and resolvePublicEventAccess'
    );
  });
});
