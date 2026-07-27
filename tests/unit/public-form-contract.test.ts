/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PUBLIC_FORM_INVENTORY,
  canSubmitForm,
  classifyPublicFormError,
  fieldAriaInvalid,
  fieldDescribedBy,
  fieldErrorId,
  firstInvalidFieldId,
  formAlertId,
  joinDescribedBy,
  submitButtonAccessibleLabel,
} from '@/lib/public-form-contract';

function source(rel: string): string {
  return readFileSync(join(process.cwd(), rel), 'utf8');
}

describe('public-form-contract helpers (#841)', () => {
  it('joinDescribedBy drops empties and joins tokens', () => {
    expect(joinDescribedBy('a', null, '', 'b', false, undefined)).toBe('a b');
    expect(joinDescribedBy(null, undefined)).toBeUndefined();
  });

  it('fieldDescribedBy prefers error id when invalid', () => {
    expect(
      fieldDescribedBy({
        invalid: true,
        errorId: 'f-error',
        helpId: 'f-help',
      }),
    ).toBe('f-error f-help');
    expect(
      fieldDescribedBy({
        invalid: false,
        errorId: 'f-error',
        helpId: 'f-help',
      }),
    ).toBe('f-help');
  });

  it('fieldAriaInvalid is true only when invalid', () => {
    expect(fieldAriaInvalid(true)).toBe(true);
    expect(fieldAriaInvalid(false)).toBeUndefined();
  });

  it('firstInvalidFieldId returns the first invalid control', () => {
    expect(
      firstInvalidFieldId([
        { id: 'a', invalid: false },
        { id: 'b', invalid: true },
        { id: 'c', invalid: true },
      ]),
    ).toBe('b');
    expect(firstInvalidFieldId([{ id: 'a', invalid: false }])).toBeNull();
  });

  it('canSubmitForm blocks loading and success-locked states', () => {
    expect(canSubmitForm({ loading: false })).toBe(true);
    expect(canSubmitForm({ loading: true })).toBe(false);
    expect(canSubmitForm({ loading: false, submitted: true })).toBe(false);
  });

  it('submitButtonAccessibleLabel switches labels by state', () => {
    const labels = {
      idle: 'Subscribe',
      loading: 'Subscribing...',
      submitted: "You're in!",
    };
    expect(submitButtonAccessibleLabel({ loading: false }, labels)).toBe(
      'Subscribe',
    );
    expect(submitButtonAccessibleLabel({ loading: true }, labels)).toBe(
      'Subscribing...',
    );
    expect(
      submitButtonAccessibleLabel({ loading: false, submitted: true }, labels),
    ).toBe("You're in!");
  });

  it('classifyPublicFormError separates network, validation, and server', () => {
    expect(
      classifyPublicFormError(new TypeError('Failed to fetch')).kind,
    ).toBe('network');
    expect(
      classifyPublicFormError(new Error('Email is required'), {
        validationMessageIncludes: /required/i,
      }).kind,
    ).toBe('validation');
    expect(classifyPublicFormError(new Error('upstream 503')).kind).toBe(
      'server',
    );
  });

  it('mints stable alert and field error ids', () => {
    expect(formAlertId('newsletter')).toBe('newsletter-form-error');
    expect(fieldErrorId('newsletter', 'email')).toBe('newsletter-email-error');
  });
});

describe('PUBLIC_FORM_INVENTORY (#841)', () => {
  it('lists newsletter as adopted and registration as Tier-C deferred', () => {
    const newsletter = PUBLIC_FORM_INVENTORY.find((e) => e.id === 'newsletter');
    const registration = PUBLIC_FORM_INVENTORY.find(
      (e) => e.id === 'registration',
    );
    expect(newsletter?.contractAdopted).toBe(true);
    expect(registration?.tierC).toBe(true);
    expect(registration?.contractAdopted).toBe(false);
  });

  it('has unique ids and non-empty paths', () => {
    const ids = PUBLIC_FORM_INVENTORY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of PUBLIC_FORM_INVENTORY) {
      expect(entry.path.length).toBeGreaterThan(8);
      expect(entry.summary.length).toBeGreaterThan(3);
    }
  });
});

describe('newsletter adopts the contract (#841)', () => {
  it('imports public-form-contract helpers', () => {
    const src = source('src/components/newsletter-signup-form.tsx');
    expect(src).toMatch(/from ['"]@\/lib\/public-form-contract['"]/);
    expect(src).toContain('canSubmitForm');
    expect(src).toContain('fieldAriaInvalid');
    expect(src).toContain('fieldDescribedBy');
    expect(src).toContain('classifyPublicFormError');
    expect(src).toContain('role="alert"');
  });
});
