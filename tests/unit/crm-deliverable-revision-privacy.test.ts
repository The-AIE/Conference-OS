/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import { ORGANIZATION_RECORD_MODELS, REMOVED_LINKED_MODELS } from '@/lib/data-subject-rights/coverage-models';
import { ACCOUNT_REFERENCE_REGISTRY, JSON_FIELD_CLASSIFICATION } from '@/lib/identity/account-reference-registry';

describe('sponsor deliverable revision privacy catalog (#890)', () => {
  it('registers the submitter as attribution that follows the person', () => {
    expect(ACCOUNT_REFERENCE_REGISTRY).toContainEqual(
      expect.objectContaining({ model: 'CrmDeliverableRevision', field: 'submittedBy', policy: 'move' }),
    );
  });

  it('classifies the payload as carrying no user id', () => {
    expect(JSON_FIELD_CLASSIFICATION['CrmDeliverableRevision.payload']?.classification).toBe('no-identity');
  });

  it('treats the revision as a shared organization row excluded from subject export and erasure', () => {
    expect(REMOVED_LINKED_MODELS).toContain('CrmDeliverableRevision');
    expect(ORGANIZATION_RECORD_MODELS.has('CrmDeliverableRevision')).toBe(true);
  });
});
