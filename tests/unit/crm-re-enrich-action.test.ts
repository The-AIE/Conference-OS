/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1250 review round 2 MUST-FIX (security): reEnrichCrmContactAction returned
 * error.message straight to the client, which can leak query fragments,
 * connection strings, or provider internals.
 *
 * Enrichment failures return fixed copy and log only bounded attempt metadata.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as CrmEnrichment from '@/lib/crm/enrichment';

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

vi.mock('@/lib/crm/enrichment', async (importOriginal) => ({
  ...await importOriginal<typeof CrmEnrichment>(),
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

import { ENRICHMENT_FAILURE_MESSAGE } from '@/lib/crm/enrichment';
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
  it('returns a stable generic message and logs only bounded metadata when the path throws', async () => {
    mocks.enrichCrmContact.mockRejectedValue(new Error(INTERNAL_LEAK));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await reEnrichCrmContactAction(
      'evt',
      'contact_1',
      'SPEAKER',
      'spk_1',
    );

    expect(result).toEqual({
      success: false,
      error: ENRICHMENT_FAILURE_MESSAGE,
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

    expect(spy).not.toHaveBeenCalled();
    expect(warnings).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(warnings.mock.calls[0][0]);
    expect(entry.code).toBe('thrown_exception');
    expect(entry.context).toEqual({ provider: 'unknown' });
    expect(entry.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(entry).not.toHaveProperty('err');
    expect(JSON.stringify(warnings.mock.calls)).not.toContain(INTERNAL_LEAK);
    warnings.mockRestore();
    spy.mockRestore();
  });

  it('still surfaces controlled application errors from enrichCrmContact ok:false', async () => {
    // Application-level denial (provider off) is intentional client copy,
    // distinct from unexpected throw leakage.
    mocks.enrichCrmContact.mockResolvedValue({
      ok: false,
      error: 'Enrichment provider not configured',
    });

    const result = await reEnrichCrmContactAction('evt', 'contact_1');
    expect(result).toEqual({
      success: false,
      error: 'Enrichment provider not configured',
    });
  });
});

// Even a regressed service result must not cross the action serialization boundary.
it('sanitizes an unexpected returned provider message without refreshing', async () => {
  mocks.enrichCrmContact.mockResolvedValue({ ok: false, error: INTERNAL_LEAK });
  const result = await reEnrichCrmContactAction('evt', 'contact_1');
  expect(result).toEqual({ success: false, error: ENRICHMENT_FAILURE_MESSAGE });
  expect(JSON.stringify(result)).not.toContain(INTERNAL_LEAK);
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});
