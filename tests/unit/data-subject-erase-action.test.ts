/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  eraseDataSubject: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/db', () => ({ prisma: { marker: 'db' } }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/data-subject-rights', async () => {
  const actual = await vi.importActual('@/lib/data-subject-rights');
  return {
    ...(actual as Record<string, unknown>),
    eraseDataSubject: mocks.eraseDataSubject,
  };
});

import { eraseDataSubjectAction } from '@/app/(admin)/organizer/compliance/data-requests/actions';
import { erasureSuccessToast } from '@/app/(admin)/organizer/compliance/data-requests/erasure-toast';
import { eraseDataSubject as publicErase } from '@/lib/data-subject-rights/erase';
import { database, email, fixture } from './erasure-pass-fixture';
vi.mock('@/lib/identity/provider', async original => ({ ...await original<object>(), findUserIdsWithVerifiedEmail: vi.fn(async () => []) }));

describe('erase data-subject action counters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_1');
  });

  it('forwards volunteer erasure counts and keeps the confirmation gate', async () => {
    mocks.eraseDataSubject.mockResolvedValue({
      requestId: 'req_1',
      status: 'COMPLETED',
      alreadyErased: false,
      anonymizedEmail: 'erased+abc@erased.invalid',
      registrationsUpdated: 0,
      scholarshipApplicationsUpdated: 0,
      virtualRegistrationsUpdated: 0,
      ticketOrdersUpdated: 0,
      groupSeatsUpdated: 0,
      cfpSubmissionsUpdated: 0,
      speakerCommsUpdated: 0,
      volunteerProfilesUpdated: 2,
      volunteerBenefitGrantsUpdated: 1,
    });

    const refused = await eraseDataSubjectAction('ada@example.com', 'nope');
    expect(refused).toEqual({
      success: false,
      error: 'Type "ERASE ada@example.com" exactly to confirm irreversible erasure.',
    });
    expect(mocks.eraseDataSubject).not.toHaveBeenCalled();

    const result = await eraseDataSubjectAction(' Ada@Example.com ', 'ERASE ada@example.com');
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.eraseDataSubject).toHaveBeenCalledWith(
      { marker: 'db' },
      {
        subjectEmail: 'ada@example.com',
        requestedByClerkId: 'admin_1',
        confirm: true,
      }
    );
    expect(result).toMatchObject({
      success: true,
      registrationsUpdated: 0,
      volunteerProfilesUpdated: 2,
      volunteerBenefitGrantsUpdated: 1,
    });
    if (!result.success) throw new Error('expected success');
    expect(erasureSuccessToast(result)).toBe(
      'Erasure completed. 0 registration(s), 2 volunteer profile(s), 1 volunteer benefit grant(s) anonymized.'
    );
    expect(erasureSuccessToast({ ...result, alreadyErased: true })).toBe(
      'Erasure completed (already anonymized or no records — idempotent).'
    );
  });

  it('returns the admin failure without writing', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const result = await eraseDataSubjectAction('ada@example.com', 'ERASE ada@example.com');
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.eraseDataSubject).not.toHaveBeenCalled();
  });
});

it('shows the retained-account reason to the operator even on an otherwise empty erasure', async () => {
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.eraseDataSubject.mockResolvedValue({ requestId: 'req_1', alreadyErased: true, reason: 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' });
  const result = await eraseDataSubjectAction('ada@example.com', 'ERASE ada@example.com');
  expect(result).toMatchObject({ success: true, reason: 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' });
  if (!result.success) throw new Error('expected success');
  expect(erasureSuccessToast(result)).toContain('UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED');
  expect(erasureSuccessToast(result)).toBe("Erasure completed. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope.");
});

it.each(['clean', 'dirty', 'timeout'])('the admin action reports the public catalog %s outcome truthfully', async outcome => {
  mocks.requireAdmin.mockResolvedValue('admin_1');
  const state = database({ newsletterSubscriber: [fixture('NewsletterSubscriber').row] });
  let verified = false, inserted = 0;
  state.control.afterCommit = isolation => {
    if (isolation === 'RepeatableRead') verified = true;
    if (outcome === 'dirty' && isolation === 'Serializable' && state.rows('auditLog').length) {
      state.rows('newsletterSubscriber').push({ ...fixture('NewsletterSubscriber').row, id: `late-${++inserted}` });
    }
  };
  if (outcome === 'timeout') state.control.onAttempt = attempt => {
    if (attempt === 3) throw Object.assign(new Error('private storage detail'), { code: 'P2028' });
  };
  mocks.eraseDataSubject.mockImplementationOnce((_db, input) => publicErase(state.db, input));
  const result = await eraseDataSubjectAction(email, `ERASE ${email}`);
  if (outcome === 'clean') {
    expect(verified).toBe(true);
    expect(result).toMatchObject({ success: true, alreadyErased: false, requestId: state.rows('dataSubjectRequest')[0].id });
    expect(state.rows('newsletterSubscriber')[0]).toMatchObject(fixture('NewsletterSubscriber').terminal);
    expect(state.rows('dataSubjectRequest')[0]).toMatchObject({ status: 'COMPLETED', notes: 'Erasure completed after catalog verification.' });
    expect(state.rows('domainEvent')[0].payload).toMatchObject({ status: 'COMPLETED', verifiedAt: expect.any(String) });
  } else {
    const error = outcome === 'dirty' ? 'ERASURE_VERIFICATION_INCOMPLETE' : 'ERASURE_TRANSACTION_TIMEOUT';
    expect(result).toEqual({ success: false, error });
    expect(state.rows('dataSubjectRequest')[0]).toMatchObject({ status: 'FAILED', notes: error, activeErasureKey: null });
    expect(state.rows('domainEvent')).toEqual([]);
  }
});
