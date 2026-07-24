/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PREFER_NOT_TO_SAY,
  aggregateSelfIdField,
  normalizeOptionalSelfIdValue,
} from '../../src/lib/scholarship-self-id';

const FORM_PATH =
  'src/app/(public)/events/[eventSlug]/scholarships/apply/scholarship-apply-form.tsx';
const ACTIONS_PATH =
  'src/app/(public)/events/[eventSlug]/scholarships/actions.ts';

describe('scholarship self-ID helpers (#27)', () => {
  it('normalizes empty optional values to null', () => {
    expect(normalizeOptionalSelfIdValue(undefined)).toBeNull();
    expect(normalizeOptionalSelfIdValue(null)).toBeNull();
    expect(normalizeOptionalSelfIdValue('')).toBeNull();
    expect(normalizeOptionalSelfIdValue('   ')).toBeNull();
    expect(normalizeOptionalSelfIdValue(PREFER_NOT_TO_SAY)).toBe(
      PREFER_NOT_TO_SAY
    );
    expect(normalizeOptionalSelfIdValue('employed')).toBe('employed');
  });

  it('aggregates counts including not provided and prefer not to say', () => {
    const buckets = aggregateSelfIdField('employmentStatus', [
      'employed',
      'employed',
      PREFER_NOT_TO_SAY,
      null,
      '',
      'student',
    ]);
    const byValue = Object.fromEntries(buckets.map((b) => [b.value, b.count]));
    expect(byValue.employed).toBe(2);
    expect(byValue.student).toBe(1);
    expect(byValue[PREFER_NOT_TO_SAY]).toBe(1);
    expect(byValue.__not_provided__).toBe(2);
  });
});

describe('public scholarship form optional self-ID wiring', () => {
  it('marks self-ID fields optional with prefer-not-to-say and reporting copy', () => {
    const source = readFileSync(join(process.cwd(), FORM_PATH), 'utf8');
    expect(source).toContain('selfIdGender');
    expect(source).toContain('selfIdRaceEthnicity');
    expect(source).toContain('selfIdDisability');
    expect(source).toContain('employmentStatus');
    expect(source).toContain('Optional, for reporting only');
    expect(source).toContain('SELF_ID_FIELD_META');
    expect(source).toContain('Skip this question');
  });

  it('server action schema accepts submissions without self-ID fields', () => {
    const source = readFileSync(join(process.cwd(), ACTIONS_PATH), 'utf8');
    expect(source).toContain('selfIdGender: optionalSelfIdSchema');
    expect(source).toContain('employmentStatus: optionalSelfIdSchema');
    expect(source).toContain('normalizeOptionalSelfIdValue');
    // Status mutations remain organizer-gated
    expect(source).toMatch(
      /export async function updateScholarshipStatus[\s\S]*?await requireAdmin\(\)/
    );
    expect(source).toMatch(
      /export async function bulkUpdateStatus[\s\S]*?await requireAdmin\(\)/
    );
  });
});

const mocks = vi.hoisted(() => ({
  assertNotDemoEventBySlug: vi.fn(),
  eventFindUnique: vi.fn(),
  scholarshipApplicationCreate: vi.fn(),
  sendEmail: vi.fn(),
  requireAdmin: vi.fn(),
  scholarshipApplicationUpdate: vi.fn(),
  scholarshipApplicationFindUnique: vi.fn(),
}));

vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: (...args: unknown[]) =>
    mocks.assertNotDemoEventBySlug(...args),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: (...args: unknown[]) => mocks.eventFindUnique(...args) },
    scholarshipApplication: {
      create: (...args: unknown[]) => mocks.scholarshipApplicationCreate(...args),
      update: (...args: unknown[]) => mocks.scholarshipApplicationUpdate(...args),
      findUnique: (...args: unknown[]) =>
        mocks.scholarshipApplicationFindUnique(...args),
    },
  },
}));

vi.mock('@/lib/resend', () => ({
  sendEmail: (...args: unknown[]) => mocks.sendEmail(...args),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: (...args: unknown[]) => mocks.requireAdmin(...args),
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

describe('submitScholarshipApplication optional self-ID', () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.assertNotDemoEventBySlug.mockReset().mockResolvedValue(undefined);
    mocks.eventFindUnique.mockReset().mockResolvedValue({
      id: 'evt_1',
      name: 'Test Conf',
      scholarshipOpen: true,
    });
    mocks.scholarshipApplicationCreate.mockReset().mockResolvedValue({
      id: 'app_1',
    });
    mocks.sendEmail.mockReset().mockResolvedValue(undefined);
    mocks.requireAdmin.mockReset();
  });

  const basePayload = {
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane@example.com',
    phone: '+12345678901',
    organization: 'Org',
    category: 'STUDENT' as const,
    careerSituation: 'A'.repeat(50),
    whyAttending: 'B'.repeat(50),
  };

  it('(a) submits successfully without self-ID / employment fields', async () => {
    const { submitScholarshipApplication } = await import(
      '../../src/app/(public)/events/[eventSlug]/scholarships/actions'
    );
    const result = await submitScholarshipApplication('test-event', basePayload);
    expect(result.success).toBe(true);
    expect(result.applicationId).toBe('app_1');
    expect(mocks.scholarshipApplicationCreate).toHaveBeenCalledOnce();
    const data = mocks.scholarshipApplicationCreate.mock.calls[0][0].data;
    expect(data.selfIdGender).toBeNull();
    expect(data.selfIdRaceEthnicity).toBeNull();
    expect(data.selfIdDisability).toBeNull();
    expect(data.employmentStatus).toBeNull();
  });

  it('persists prefer-not-to-say when provided', async () => {
    const { submitScholarshipApplication } = await import(
      '../../src/app/(public)/events/[eventSlug]/scholarships/actions'
    );
    const result = await submitScholarshipApplication('test-event', {
      ...basePayload,
      selfIdGender: PREFER_NOT_TO_SAY,
      employmentStatus: 'employed',
    });
    expect(result.success).toBe(true);
    const data = mocks.scholarshipApplicationCreate.mock.calls[0][0].data;
    expect(data.selfIdGender).toBe(PREFER_NOT_TO_SAY);
    expect(data.employmentStatus).toBe('employed');
  });

  it('(b) scholarship status transitions require organizer (requireAdmin)', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('NEXT_REDIRECT'));
    const { updateScholarshipStatus } = await import(
      '../../src/app/(public)/events/[eventSlug]/scholarships/actions'
    );
    const result = await updateScholarshipStatus('app_1', 'PENDING');
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    // Fail-closed: auth throw becomes failed update, never mutates without admin
    expect(result.success).toBe(false);
    expect(mocks.scholarshipApplicationUpdate).not.toHaveBeenCalled();
  });
});
