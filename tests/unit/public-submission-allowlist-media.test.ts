/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * submitMediaRegistration success payload is the caller's new application
 * id and whether the confirmation email was sent. A reviewer or other
 * applicant field on the stored row must not ride along.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const VICTIM = 'victim@example.com';
const CALLER_EMAIL = 'jane@outlet.example';

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  eventFindUnique: vi.fn(),
  mediaCreate: vi.fn(),
  mediaUpdate: vi.fn(),
  mediaUpdateMany: vi.fn(),
  sendEmail: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  assertNotBot: vi.fn(),
  recordActivity: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: mocks.headers,
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    mediaRegistration: {
      create: mocks.mediaCreate,
      update: mocks.mediaUpdate,
      updateMany: mocks.mediaUpdateMany,
    },
  },
}));

vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/demo-mode-guard')>();
  return {
    ...actual,
    assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
    assertNotDemoEvent: vi.fn(),
  };
});
vi.mock('@/lib/auth', () => ({
  requireAdmin: vi.fn(),
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import { submitMediaRegistration } from '@/app/(public)/events/[eventSlug]/media/actions';

const ACTIONS_PATH = 'src/app/(public)/events/[eventSlug]/media/actions.ts';
const MARKER =
  "// server-action-guard: public — public page /events/[eventSlug]/media creates the caller's own registration after assertPublicActionRateLimit('public:media-registration-submit') and assertNotBot";

const VALID_FORM = {
  firstName: 'Jane',
  lastName: 'Reporter',
  email: CALLER_EMAIL,
  outlet: 'Outlet News',
  roleTitle: 'Staff writer',
  portfolioUrl: 'https://outlet.example/jane',
  coverageIntent: 'Covering keynotes and startup product launches on the floor.',
  datesAttending: 'Day 1 only',
};

describe('submitMediaRegistration public success allowlist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.headers.mockResolvedValue({
      get: () => null,
    });
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Test Conf',
    });
    mocks.mediaCreate.mockResolvedValue({
      id: 'media-caller-1',
      firstName: 'Jane',
      lastName: 'Reporter',
      outlet: 'Outlet News',
      email: CALLER_EMAIL,
      reviewerEmail: VICTIM,
      otherApplicantEmail: VICTIM,
    });
    mocks.mediaUpdate.mockResolvedValue({
      id: 'other-media',
      reviewerEmail: VICTIM,
    });
    mocks.mediaUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.recordActivity.mockResolvedValue({
      ok: true,
      id: 'act_1',
      created: true,
    });
  });

  it('returns only id and emailSent and writes the caller email', async () => {
    const result = await submitMediaRegistration('test-event', VALID_FORM);

    expect(result.success).toBe(true);
    expect(Object.keys(result).sort()).toEqual([
      'applicationId',
      'emailSent',
      'success',
    ]);
    expect(result).toEqual({
      success: true,
      applicationId: 'media-caller-1',
      emailSent: true,
    });
    expect(JSON.stringify(result)).not.toContain(VICTIM);
    expect(JSON.stringify(result)).not.toContain('reviewerEmail');
    expect(JSON.stringify(result)).not.toContain('otherApplicantEmail');

    expect(mocks.mediaCreate).toHaveBeenCalledTimes(1);
    const created = mocks.mediaCreate.mock.calls[0][0] as {
      data: { email: string; id?: string };
      where?: { id?: string };
    };
    expect(created.data.email).toBe(CALLER_EMAIL);
    expect(created.data.id).toBeUndefined();
    expect(created.where).toBeUndefined();
    expect(mocks.mediaUpdate).not.toHaveBeenCalled();
    expect(mocks.mediaUpdateMany).not.toHaveBeenCalled();
  });

  it('is marked public for the media page with the rate limit and bot gate', () => {
    const source = readFileSync(join(process.cwd(), ACTIONS_PATH), 'utf8');
    const marker = source
      .slice(0, source.indexOf('export async function submitMediaRegistration'))
      .split('\n')
      .at(-2);
    expect(marker).toBe(MARKER);
  });
});
