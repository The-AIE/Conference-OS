/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ContactSpine from '@/lib/crm/contact-spine';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(async () => 'user-1'),
  getSiteOrganizationId: vi.fn(async () => 'org-1'),
  eventFindUnique: vi.fn(),
  crmContactFindMany: vi.fn(),
  collisionFindUnique: vi.fn(),
  collisionUpdateMany: vi.fn(),
  transaction: vi.fn(),
  ensureCrmContact: vi.fn(),
  ensureCrmContactLink: vi.fn(),
  recordCrmContactCollision: vi.fn(),
  acceptCrmContactCollision: vi.fn(),
  rejectCrmContactCollision: vi.fn(),
  partnerSelfLinkSubjectId: vi.fn(
    (contactId: string, eventId: string) => `${contactId}:${eventId}`,
  ),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('@/lib/crm/contact-spine', () => ({
  getSiteOrganizationId: mocks.getSiteOrganizationId,
  ensureCrmContact: mocks.ensureCrmContact,
  ensureCrmContactLink: mocks.ensureCrmContactLink,
  recordCrmContactCollision: mocks.recordCrmContactCollision,
  acceptCrmContactCollision: mocks.acceptCrmContactCollision,
  rejectCrmContactCollision: mocks.rejectCrmContactCollision,
  partnerSelfLinkSubjectId: mocks.partnerSelfLinkSubjectId,
  CRM_COLLISION_SOURCES: {
    backfill: 'backfill',
    csvImport: 'csv_import',
    registrationApi: 'registration_api',
    registrationPublic: 'registration_public',
    historicalAudit: 'historical_audit',
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: (...args: unknown[]) => mocks.eventFindUnique(...args),
    },
    crmContactCollision: { findUnique: mocks.collisionFindUnique, updateMany: mocks.collisionUpdateMany },
    $transaction: mocks.transaction,
    crmContact: {
      findMany: (...args: unknown[]) => mocks.crmContactFindMany(...args),
    },
  },
}));

vi.mock('@/lib/crm/subject', () => ({
  resolveCrmSubject: vi.fn(),
}));
vi.mock('@/lib/crm/activity', () => ({ recordCrmActivity: vi.fn() }));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: vi.fn(),
}));

vi.mock('@/lib/crm/enrichment', () => ({
  enrichCrmContact: vi.fn(),
}));

import {
  applyProspectCsvAction,
  acceptCrmContactCollisionAction,
} from '../../src/app/(admin)/organizer/events/[slug]/crm/actions';

const CSV = `email,first name,last name,company,title,phone,tags,role
charles@example.com,Charles,Babbage,Difference Engine,Engineer,555-0100,vip,sponsor
`;

describe('applyProspectCsvAction collision persistence (#1313)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue({ id: 'evt-1', slug: 'example-conf' });
    mocks.crmContactFindMany.mockResolvedValue([
      {
        id: 'c-existing',
        email: 'charles@example.com',
        firstName: 'Chuck',
        lastName: 'Different',
        companyName: null,
      },
    ]);
    mocks.recordCrmContactCollision.mockResolvedValue({
      id: 'col-1',
      created: true,
    });
  });

  it('writes the full incoming payload at apply time, not preview', async () => {
    const result = await applyProspectCsvAction('example-conf', CSV);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.collisions).toBe(1);
    expect(result.created).toBe(0);
    expect(result.failed).toBe(0);
    expect(mocks.recordCrmContactCollision).toHaveBeenCalledTimes(1);
    expect(mocks.recordCrmContactCollision).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        contactId: 'c-existing',
        source: 'csv_import',
        incomingEmail: 'charles@example.com',
        incomingFirstName: 'Charles',
        incomingLastName: 'Babbage',
        incomingCompanyName: 'Difference Engine',
        incomingJobTitle: 'Engineer',
        incomingPhone: '555-0100',
        incomingTags: ['vip'],
        incomingRoleHints: ['sponsor'],
        incomingSubjectKind: 'PARTNER',
        incomingEventId: 'evt-1',
      }),
    );
    expect(mocks.ensureCrmContact).not.toHaveBeenCalled();
  });

  it('isolates a mid-batch failure and reports partial success', async () => {
    mocks.crmContactFindMany.mockResolvedValue([]);
    mocks.ensureCrmContact
      .mockResolvedValueOnce({ status: 'created', contactId: 'c-new' })
      .mockRejectedValueOnce(new Error('injected failure'));
    const multi = `email,first name,last name
ok@example.com,Ok,Person
bad@example.com,Bad,Person
`;
    const result = await applyProspectCsvAction('example-conf', multi);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.created).toBe(1);
    expect(result.failed).toBe(1);
  });
});

describe('acceptCrmContactCollisionAction (#1313)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue({ id: 'evt-1', slug: 'example-conf' });
    mocks.acceptCrmContactCollision.mockResolvedValue({
      ok: true,
      contactId: 'c-1',
      linkStatus: 'created',
    });
  });

  it('accept creates the link rather than only flipping status', async () => {
    // #1598 review round 3: the Server Action now requires a snapshot
    // fingerprint at this boundary (the review modal always has one).
    const fingerprint = `v2:${'a'.repeat(64)}`;
    const result = await acceptCrmContactCollisionAction('example-conf', 'col-1', fingerprint);
    expect(result.success).toBe(true);
    expect(mocks.acceptCrmContactCollision).toHaveBeenCalledWith({
      collisionId: 'col-1', organizationId: 'org-1',
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: fingerprint,
    });
    expect(result.message).toMatch(/contact linked/i);
  });

  it('refuses to call through when no snapshot fingerprint is supplied (#1598 review round 3)', async () => {
    // Exercise the real service boundary; mocking it successful would bypass token validation.
    const service = await vi.importActual<typeof ContactSpine>('@/lib/crm/contact-spine');
    mocks.acceptCrmContactCollision.mockImplementationOnce(service.acceptCrmContactCollision);
    const result = await acceptCrmContactCollisionAction('example-conf', 'col-1');
    expect(result.success).toBe(false);
    expect(result).toEqual({ success: false, error: 'Missing snapshot fingerprint — refresh and try again.' });
    expect(mocks.collisionFindUnique).not.toHaveBeenCalled();
    expect(mocks.collisionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
