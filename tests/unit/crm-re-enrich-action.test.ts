/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1250 review round 2 MUST-FIX (security): reEnrichCrmContactAction returned
 * error.message straight to the client, which can leak query fragments,
 * connection strings, or provider internals.
 *
 * Convention matched: deliverable actions log server-side and return a
 * stable generic string (see createCrmDeliverableAction).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventFindUnique: vi.fn(),
  crmContactFindUnique: vi.fn(),
  enrichCrmContact: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: (...args: unknown[]) => mocks.requireAdmin(...args),
}));

vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mocks.revalidatePath(...args),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: (...args: unknown[]) => mocks.eventFindUnique(...args),
    },
    crmContact: {
      findUnique: (...args: unknown[]) => mocks.crmContactFindUnique(...args),
    },
  },
}));

vi.mock('@/lib/crm/enrichment', () => ({
  enrichCrmContact: (...args: unknown[]) => mocks.enrichCrmContact(...args),
}));

// Other action imports pull optional modules; keep them inert.
vi.mock('@/lib/crm/subject', () => ({
  resolveCrmSubject: vi.fn(),
}));
vi.mock('@/lib/crm/activity', () => ({ recordCrmActivity: vi.fn() }));
vi.mock('@/lib/crm/local-core', () => ({
  isValidCrmNoteBody: () => true,
  isValidCrmTagName: () => true,
  isValidCrmTaskTitle: () => true,
  isCrmPipelineStage: () => false,
  isCrmSubjectKind: () => true,
  normalizeCrmNoteBody: (s: string) => s,
  normalizeCrmTagName: (s: string) => s,
  normalizeCrmTaskTitle: (s: string) => s,
  pipelineStageWriteSideEffects: () => ({}),
}));
vi.mock('@/lib/activity-write', () => ({
  ACTIVITY_EVENT_NAMES: {},
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: vi.fn(),
}));
vi.mock('@/lib/crm/contact-spine', () => ({
  ensureCrmContact: vi.fn(),
  ensureCrmContactLink: vi.fn(),
  getSiteOrganizationId: vi.fn(),
}));
vi.mock('@/lib/crm/prospect-import', () => ({
  planProspectCsvImport: vi.fn(),
}));

import { reEnrichCrmContactAction } from '../../src/app/(admin)/organizer/events/[slug]/crm/actions';

const INTERNAL_LEAK =
  'prisma query failed: SELECT * FROM "CrmContact" WHERE email=... host=ep-secret-conn-string.neon.tech';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.eventFindUnique.mockResolvedValue({ id: 'evt_1', slug: 'evt' });
  mocks.crmContactFindUnique.mockResolvedValue({ id: 'contact_1' });
});

describe('reEnrichCrmContactAction — no raw error.message to client (#1250 round 2)', () => {
  it('returns a stable generic message and logs detail server-side when the path throws', async () => {
    mocks.enrichCrmContact.mockRejectedValue(new Error(INTERNAL_LEAK));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await reEnrichCrmContactAction(
      'evt',
      'contact_1',
      'SPEAKER',
      'spk_1',
    );

    expect(result).toEqual({
      success: false,
      error: 'Re-enrich failed',
    });
    // The recognisable internal string must not appear in anything the
    // client receives. Old code returned error.message verbatim and would
    // fail this assertion.
    expect(JSON.stringify(result)).not.toContain(INTERNAL_LEAK);
    expect(JSON.stringify(result)).not.toMatch(
      /prisma|ep-secret|neon\.tech|SELECT/i,
    );
    // No personal data in returned message either.
    expect(JSON.stringify(result)).not.toMatch(/@|email/i);

    expect(spy).toHaveBeenCalledWith(
      'reEnrichCrmContactAction failed:',
      expect.any(Error),
    );
    spy.mockRestore();
  });

  it('still surfaces controlled application errors from enrichCrmContact ok:false', async () => {
    // Application-level denial (provider off) is intentional client copy,
    // distinct from unexpected throw leakage.
    mocks.enrichCrmContact.mockResolvedValue({
      ok: false,
      error: 'Enrichment is disabled',
    });

    const result = await reEnrichCrmContactAction('evt', 'contact_1');
    expect(result).toEqual({
      success: false,
      error: 'Enrichment is disabled',
    });
  });
});
