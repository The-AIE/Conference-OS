/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  SECRETS_ENCRYPTION_PREFIX,
  isEncryptedSecret,
} from '@/lib/field-encryption';
import { isSensitiveRegistrationQuestionLabel } from '@/lib/registration-questions';
import {
  openRegistrationAnswerValue,
  sealRegistrationAnswerValue,
  toRegistrationAnswerCreateRows,
} from '@/lib/registration-answer-encryption';

function setTestKey(bytes = randomBytes(32)): void {
  process.env.SECRETS_ENCRYPTION_KEY = bytes.toString('base64');
}

describe('registration answer encryption (#95)', () => {
  const original = process.env.SECRETS_ENCRYPTION_KEY;

  beforeEach(() => {
    delete process.env.SECRETS_ENCRYPTION_KEY;
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.SECRETS_ENCRYPTION_KEY;
    } else {
      process.env.SECRETS_ENCRYPTION_KEY = original;
    }
  });

  it('classifies dietary and accessibility labels as sensitive, not t-shirt', () => {
    expect(isSensitiveRegistrationQuestionLabel('Dietary preferences')).toBe(
      true
    );
    expect(
      isSensitiveRegistrationQuestionLabel('Any food allergies?')
    ).toBe(true);
    expect(
      isSensitiveRegistrationQuestionLabel('Accessibility / ADA needs')
    ).toBe(true);
    expect(isSensitiveRegistrationQuestionLabel('Allergies')).toBe(true);
    expect(
      isSensitiveRegistrationQuestionLabel('Accessibility needs')
    ).toBe(true);
    expect(
      isSensitiveRegistrationQuestionLabel('Accommodation request')
    ).toBe(true);
    expect(isSensitiveRegistrationQuestionLabel('T-shirt size')).toBe(false);
    expect(isSensitiveRegistrationQuestionLabel('Company name')).toBe(false);
    expect(isSensitiveRegistrationQuestionLabel(null)).toBe(false);
  });

  it('seals sensitive answers when key is set and dual-reads them open', () => {
    setTestKey();
    const plain = 'Severe peanut allergy; epinephrine';
    const sealed = sealRegistrationAnswerValue(plain, 'Dietary requirements');
    expect(typeof sealed).toBe('string');
    expect(isEncryptedSecret(sealed as string)).toBe(true);
    expect((sealed as string).startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(true);
    expect(sealed).not.toContain('peanut');
    expect(openRegistrationAnswerValue(sealed)).toBe(plain);
  });

  it('does not seal non-sensitive answers', () => {
    setTestKey();
    const plain = 'XL';
    const stored = sealRegistrationAnswerValue(plain, 'T-shirt size');
    expect(stored).toBe('XL');
    expect(isEncryptedSecret(stored as string)).toBe(false);
  });

  it('dual-reads legacy plaintext sensitive answers', () => {
    setTestKey();
    expect(openRegistrationAnswerValue('Legacy gluten-free note')).toBe(
      'Legacy gluten-free note'
    );
    expect(openRegistrationAnswerValue(['dairy-free', 'nut-free'])).toEqual([
      'dairy-free',
      'nut-free',
    ]);
  });

  it('toRegistrationAnswerCreateRows seals only sensitive question ids', () => {
    setTestKey();
    const rows = toRegistrationAnswerCreateRows(
      'reg_1',
      [
        { questionId: 'q_diet', value: 'vegan' },
        { questionId: 'q_shirt', value: 'M' },
      ],
      [
        { id: 'q_diet', label: 'Dietary preference' },
        { id: 'q_shirt', label: 'T-shirt size' },
      ]
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]!.registrationId).toBe('reg_1');
    expect(isEncryptedSecret(rows[0]!.value as string)).toBe(true);
    expect(openRegistrationAnswerValue(rows[0]!.value)).toBe('vegan');
    expect(rows[1]!.value).toBe('M');
  });

  it('stores plaintext when encryption key is unset (local/dev dual-write)', () => {
    const sealed = sealRegistrationAnswerValue(
      'kosher meals',
      'Meal / dietary needs'
    );
    // sealJsonField without key returns plaintext JSON text for objects;
    // for strings it may return the string itself via sealSecret behavior.
    expect(openRegistrationAnswerValue(sealed)).toBe('kosher meals');
  });
});
