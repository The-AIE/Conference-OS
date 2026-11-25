/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * submitScholarshipApplication success payload is the caller's new
 * application id. A reviewer or other applicant field on the stored row
 * must not ride along.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const VICTIM = 'victim@example.com';
const CALLER_EMAIL = 'jane.applicant@example.com';

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  eventFindUnique: vi.fn(),
  scholarshipCreate: vi.fn(),
  scholarshipUpdate: vi.fn(),
  scholarshipUpdateMany: vi.fn(),
  sendEmail: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  assertNotBot: vi.fn(),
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
    scholarshipApplication: {
      create: mocks.scholarshipCreate,
      update: mocks.scholarshipUpdate,
      updateMany: mocks.scholarshipUpdateMany,
    },
  },
}));

vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
  DemoModeMutationError: class DemoModeMutationError extends Error {},
}));
vi.mock('@/lib/auth', () => ({
  requireAdmin: vi.fn(),
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

import { submitScholarshipApplication } from '@/app/(public)/events/[eventSlug]/scholarships/actions';

const ACTIONS_PATH = 'src/app/(public)/events/[eventSlug]/scholarships/actions.ts';
const MARKER =
  "// server-action-guard: public — public page /events/[eventSlug]/scholarships creates the caller's own application after assertPublicActionRateLimit('public:scholarship-submit') and assertNotBot";

const VALID_FORM = {
  firstName: 'Jane',
  lastName: 'Doe',
  email: CALLER_EMAIL,
  phone: '+15551234567',
  organization: 'Acme Corp',
  homeState: 'NC',
  category: 'STUDENT' as const,
  careerSituation: 'A'.repeat(50),
  whyAttending: 'B'.repeat(50),
  linkedinUrl: '',
};

describe('submitScholarshipApplication public success allowlist', () => {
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
      scholarshipOpen: true,
    });
    mocks.scholarshipCreate.mockResolvedValue({
      id: 'app-caller-1',
      email: CALLER_EMAIL,
      reviewerEmail: VICTIM,
      otherApplicantEmail: VICTIM,
    });
    mocks.scholarshipUpdate.mockResolvedValue({
      id: 'other-application',
      reviewerEmail: VICTIM,
    });
    mocks.scholarshipUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sendEmail.mockResolvedValue(undefined);
  });

  it('returns only the new application id and writes the caller email', async () => {
    const result = await submitScholarshipApplication('test-event', VALID_FORM);

    expect(result.success).toBe(true);
    expect(Object.keys(result).sort()).toEqual(['applicationId', 'success']);
    expect(result).toEqual({ success: true, applicationId: 'app-caller-1' });
    expect(JSON.stringify(result)).not.toContain(VICTIM);
    expect(JSON.stringify(result)).not.toContain('reviewerEmail');
    expect(JSON.stringify(result)).not.toContain('otherApplicantEmail');

    expect(mocks.scholarshipCreate).toHaveBeenCalledTimes(1);
    const created = mocks.scholarshipCreate.mock.calls[0][0] as {
      data: { email: string; id?: string };
      where?: { id?: string };
    };
    expect(created.data.email).toBe(CALLER_EMAIL);
    expect(created.data.id).toBeUndefined();
    expect(created.where).toBeUndefined();
    expect(mocks.scholarshipUpdate).not.toHaveBeenCalled();
    expect(mocks.scholarshipUpdateMany).not.toHaveBeenCalled();
  });

  it('is marked public for the scholarships page with the rate limit and bot gate', () => {
    const source = readFileSync(join(process.cwd(), ACTIONS_PATH), 'utf8');
    const marker = source
      .slice(0, source.indexOf('export async function submitScholarshipApplication'))
      .split('\n')
      .at(-2);
    expect(marker).toBe(MARKER);
  });
});
