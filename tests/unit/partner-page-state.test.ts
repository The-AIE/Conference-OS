/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import { ORGANIZATION_RECORD_MODELS, REMOVED_LINKED_MODELS } from '@/lib/data-subject-rights/coverage-models';
import { ACCOUNT_REFERENCE_REGISTRY, JSON_FIELD_CLASSIFICATION } from '@/lib/identity/account-reference-registry';
import { partnerPageVisibility, usesLegacyPartnerPage } from '@/lib/partner-page-state';

describe('partner page publication state (#886)', () => {
  it('separates a missing record, a draft, a published revision and a withdrawn page', () => {
    expect(partnerPageVisibility(null)).toBe('legacy');
    expect(partnerPageVisibility(undefined)).toBe('legacy');
    expect(partnerPageVisibility({ status: 'DRAFT' })).toBe('draft');
    expect(partnerPageVisibility({ status: 'PUBLISHED' })).toBe('published');
    expect(partnerPageVisibility({ status: 'WITHDRAWN' })).toBe('withdrawn');
  });

  it('selects the legacy page only when no record exists', () => {
    expect(usesLegacyPartnerPage(null)).toBe(true);
    for (const status of ['DRAFT', 'PUBLISHED', 'WITHDRAWN']) {
      expect(usesLegacyPartnerPage({ status })).toBe(false);
    }
  });

  it('keeps an unrecognized status hidden instead of public or legacy', () => {
    const state = partnerPageVisibility({ status: 'ARCHIVED' });
    expect(state).toBe('draft');
    expect(usesLegacyPartnerPage({ status: 'ARCHIVED' })).toBe(false);
  });
});

describe('partner page privacy catalog (#886)', () => {
  it('registers editor, publisher and withdrawer ids as attribution that follows the person', () => {
    for (const field of ['publishedBy', 'withdrawnBy', 'updatedBy']) {
      expect(ACCOUNT_REFERENCE_REGISTRY).toContainEqual(
        expect.objectContaining({ model: 'PartnerPage', field, policy: 'move' })
      );
    }
  });

  it('classifies both content snapshots as carrying no user id', () => {
    expect(JSON_FIELD_CLASSIFICATION['PartnerPage.draft']?.classification).toBe('no-identity');
    expect(JSON_FIELD_CLASSIFICATION['PartnerPage.published']?.classification).toBe('no-identity');
  });

  it('treats the record as a shared organization row excluded from subject export and erasure', () => {
    expect(REMOVED_LINKED_MODELS).toContain('PartnerPage');
    expect(ORGANIZATION_RECORD_MODELS.has('PartnerPage')).toBe(true);
  });
});
