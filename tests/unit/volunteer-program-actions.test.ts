/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoModeMutationError } from '@/lib/demo-mode-guard';
import { eventAccessCookieName } from '@/lib/event-access';

const mocks = vi.hoisted(() => ({
  assertPublicActionRateLimit: vi.fn(),
  assertNotBot: vi.fn(),
  resolvePublicEventAccess: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  cookies: vi.fn(),
  cookieGet: vi.fn(),
  revalidatePath: vi.fn(),
  submitVolunteerApplication: vi.fn(),
  recordRecordingPhotoRelease: vi.fn(),
  volunteerNeedCreate: vi.fn(),
  volunteerSignupCreate: vi.fn(),
  ticketCreate: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: mocks.assertPublicActionRateLimit,
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));

vi.mock('@/lib/public-event-access', () => ({
  resolvePublicEventAccess: mocks.resolvePublicEventAccess,
}));

vi.mock('@/lib/demo-mode-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/demo-mode-guard')>();
  return {
    ...actual,
    assertNotDemoEvent: mocks.assertNotDemoEvent,
  };
});

vi.mock('next/headers', () => ({
  cookies: mocks.cookies,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock('@/lib/volunteer-program-service', () => ({
  submitVolunteerApplication: mocks.submitVolunteerApplication,
}));

vi.mock('@/lib/recording-release-consent', () => ({
  recordRecordingPhotoRelease: mocks.recordRecordingPhotoRelease,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    volunteerNeed: { create: mocks.volunteerNeedCreate },
    volunteerSignup: { create: mocks.volunteerSignupCreate },
    ticket: { create: mocks.ticketCreate },
  },
}));

import { submitVolunteerInterestAction } from '../../src/app/(public)/events/[eventSlug]/volunteers/program-actions';

const SERVER_EVENT = {
  id: 'event_server',
  slug: 'summit',
  visibility: 'PUBLIC' as const,
  accessPasswordHash: null,
};

const application = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  phone: null,
  interests: ['check-in', 'other'],
  availability: 'Mornings',
  skills: 'Registration',
  otherHelp: 'Wherever needed',
};

function allowGuards() {
  mocks.assertPublicActionRateLimit.mockResolvedValue({ ok: true });
  mocks.assertNotBot.mockResolvedValue({ ok: true });
  mocks.resolvePublicEventAccess.mockResolvedValue({
    ok: true,
    event: SERVER_EVENT,
  });
  mocks.assertNotDemoEvent.mockResolvedValue(undefined);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookies.mockResolvedValue({ get: mocks.cookieGet });
  mocks.cookieGet.mockReturnValue({ value: 'unlock-token' });
  allowGuards();
  mocks.submitVolunteerApplication.mockResolvedValue({
    ok: true,
    value: { status: 'accepted' },
  });
});

describe('submitVolunteerInterestAction', () => {
  it('checks rate limit, bot, password access, then demo before the service', async () => {
    const order: string[] = [];
    mocks.assertPublicActionRateLimit.mockImplementation(async () => {
      order.push('rate');
      return { ok: true };
    });
    mocks.assertNotBot.mockImplementation(async () => {
      order.push('bot');
      return { ok: true };
    });
    mocks.resolvePublicEventAccess.mockImplementation(async () => {
      order.push('access');
      return { ok: true, event: SERVER_EVENT };
    });
    mocks.assertNotDemoEvent.mockImplementation(async () => {
      order.push('demo');
    });
    mocks.submitVolunteerApplication.mockImplementation(async () => {
      order.push('service');
      return { ok: true, value: { status: 'accepted' } };
    });

    const result = await submitVolunteerInterestAction('summit', application);

    expect(order).toEqual(['rate', 'bot', 'access', 'demo', 'service']);
    expect(result).toEqual({ ok: true, value: { status: 'accepted' } });
    expect(mocks.assertPublicActionRateLimit).toHaveBeenCalledWith(
      'public:volunteer-interest',
      'publicForm',
    );
    expect(mocks.submitVolunteerApplication).toHaveBeenCalledWith(
      'event_server',
      application,
    );
    expect(mocks.submitVolunteerApplication.mock.calls[0]).toHaveLength(2);
  });

  it('submits interest when the event has no published needs', async () => {
    const result = await submitVolunteerInterestAction('summit', application);

    expect(result).toEqual({ ok: true, value: { status: 'accepted' } });
    expect(mocks.volunteerNeedCreate).not.toHaveBeenCalled();
    expect(mocks.volunteerSignupCreate).not.toHaveBeenCalled();
    expect(mocks.ticketCreate).not.toHaveBeenCalled();
    expect(mocks.recordRecordingPhotoRelease).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/ticket|pass issued|role assigned|waiver acceptance/i);
  });

  it('reads the canonical unlock cookie and passes that token to access resolution', async () => {
    await submitVolunteerInterestAction('summit', application);

    expect(mocks.cookieGet).toHaveBeenCalledWith(eventAccessCookieName('summit'));
    expect(mocks.resolvePublicEventAccess).toHaveBeenCalledWith(
      'summit',
      'unlock-token',
    );
  });

  it('returns the same not-available result for an unknown event and a locked private event', async () => {
    mocks.resolvePublicEventAccess.mockResolvedValueOnce({
      ok: false,
      status: 404,
      error: 'Event not found',
    });
    const unknown = await submitVolunteerInterestAction('missing', application);

    mocks.resolvePublicEventAccess.mockResolvedValueOnce({
      ok: false,
      status: 401,
      error: 'This event requires an access password',
    });
    const locked = await submitVolunteerInterestAction('summit', application);

    expect(unknown).toEqual(locked);
    expect(unknown).toEqual({
      ok: false,
      code: 'not_available',
      message: 'Volunteer interest is not available for this event.',
    });
    expect(mocks.assertNotDemoEvent).not.toHaveBeenCalled();
    expect(mocks.submitVolunteerApplication).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('stops on rate limit and bot classification before any event lookup', async () => {
    mocks.assertPublicActionRateLimit.mockResolvedValueOnce({
      ok: false,
      error: 'Too many requests. Please try again shortly.',
    });
    const limited = await submitVolunteerInterestAction('summit', application);

    expect(limited).toEqual({
      ok: false,
      code: 'rate_limited',
      message: 'Too many requests. Please try again shortly.',
    });
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
    expect(mocks.resolvePublicEventAccess).not.toHaveBeenCalled();

    allowGuards();
    mocks.assertNotBot.mockResolvedValueOnce({
      ok: false,
      error: 'Request blocked.',
    });
    const bot = await submitVolunteerInterestAction('summit', application);
    expect(bot).toEqual({ ok: false, code: 'bot', message: 'Request blocked.' });
    expect(mocks.resolvePublicEventAccess).not.toHaveBeenCalled();
    expect(mocks.submitVolunteerApplication).not.toHaveBeenCalled();
  });

  it('refuses a demo event before the service writes', async () => {
    mocks.assertNotDemoEvent.mockRejectedValueOnce(new DemoModeMutationError());

    const result = await submitVolunteerInterestAction('summit', application);

    expect(result).toEqual({
      ok: false,
      code: 'demo',
      message: 'Mutations are not permitted in Demo Mode.',
    });
    expect(mocks.submitVolunteerApplication).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('passes disabled, expired, and stale-waiver failures through without revalidating', async () => {
    mocks.submitVolunteerApplication.mockResolvedValueOnce({
      ok: false,
      code: 'program_disabled',
      message: 'Volunteer interest is not open for this event.',
    });
    const disabled = await submitVolunteerInterestAction('summit', application);

    mocks.submitVolunteerApplication.mockResolvedValueOnce({
      ok: false,
      code: 'deadline_passed',
      message: 'The volunteer interest deadline has passed.',
    });
    const expired = await submitVolunteerInterestAction('summit', application);

    const waiver = { version: 3, text: 'Current synthetic wording.' };
    mocks.submitVolunteerApplication.mockResolvedValueOnce({
      ok: false,
      code: 'waiver_stale',
      message: 'The waiver changed. Review the current wording.',
      waiver,
    });
    const stale = await submitVolunteerInterestAction('summit', application);

    mocks.submitVolunteerApplication.mockResolvedValueOnce({
      ok: false,
      code: 'waiver_unchecked',
      message: 'Accept the waiver to continue.',
    });
    const unchecked = await submitVolunteerInterestAction('summit', {
      ...application,
      waiver: { accepted: false, typedName: '', version: 2 },
    });

    expect(disabled).toMatchObject({ ok: false, code: 'program_disabled' });
    expect(expired).toMatchObject({ ok: false, code: 'deadline_passed' });
    expect(stale).toEqual({
      ok: false,
      code: 'waiver_stale',
      message: 'The waiver changed. Review the current wording.',
      waiver,
    });
    expect(unchecked).toMatchObject({ ok: false, code: 'waiver_unchecked' });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('returns identical accepted results for a new application and a duplicate email', async () => {
    const first = await submitVolunteerInterestAction('summit', application);
    const duplicate = await submitVolunteerInterestAction('summit', application);

    expect(first).toEqual(duplicate);
    expect(first).toEqual({ ok: true, value: { status: 'accepted' } });
    expect(JSON.stringify(first)).not.toMatch(/duplicate|profile|ticket|waiver/i);
  });

  it('uses the resolved event id and revalidates that slug only after acceptance', async () => {
    mocks.resolvePublicEventAccess.mockResolvedValue({
      ok: true,
      event: { ...SERVER_EVENT, slug: 'server-slug' },
    });

    const result = await submitVolunteerInterestAction('client-slug', {
      ...application,
      eventId: 'other-event',
      actorId: 'forged',
      acceptedAt: '2020-01-01T00:00:00.000Z',
    });

    expect(result.ok).toBe(true);
    expect(mocks.submitVolunteerApplication).toHaveBeenCalledWith(
      'event_server',
      expect.objectContaining({ eventId: 'other-event', actorId: 'forged' }),
    );
    expect(mocks.submitVolunteerApplication.mock.calls[0][0]).toBe('event_server');
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(2);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/events/server-slug/volunteers',
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/server-slug/volunteers',
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalledWith(
      '/events/client-slug/volunteers',
    );
  });

  it('hides unexpected service errors and does not revalidate', async () => {
    mocks.submitVolunteerApplication.mockRejectedValueOnce(
      new Error('PrismaClientKnownRequestError: secret column'),
    );

    const result = await submitVolunteerInterestAction('summit', application);

    expect(result).toEqual({
      ok: false,
      code: 'unavailable',
      message: 'Volunteer interest could not be submitted. Please try again.',
    });
    expect(JSON.stringify(result)).not.toMatch(/Prisma|secret column/);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
