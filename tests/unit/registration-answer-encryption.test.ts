/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  SECRETS_ENCRYPTION_PREFIX,
  isEncryptedSecret,
  sealJsonField,
  FIELD_AAD,
} from '@/lib/field-encryption';
import { isSensitiveRegistrationQuestionLabel } from '@/lib/registration-questions';
import {
  openRegistrationAnswerValue,
  sealRegistrationAnswerValue,
  toRegistrationAnswerCreateRows,
  openRegistrationAnswerForReport,
} from '@/lib/registration-answer-encryption';

const context = { registrationId: 'reg_1', questionId: 'q_diet', question: { label: 'Dietary needs' } };

function setTestKey(bytes = randomBytes(32)): void {
  process.env.SECRETS_ENCRYPTION_KEY = bytes.toString('base64');
}

afterEach(() => vi.unstubAllEnvs());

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

  it('binds new ciphertext to both registration and question ids (#534)', () => {
    setTestKey();
    const [row] = toRegistrationAnswerCreateRows(context.registrationId,
      [{ questionId: context.questionId, value: 'private answer' }],
      [{ id: context.questionId, label: context.question.label }]);
    expect(openRegistrationAnswerValue(row!.value, context)).toBe('private answer');
    expect(() => openRegistrationAnswerValue(row!.value, { ...context, registrationId: 'reg_other' })).toThrow();
    expect(() => openRegistrationAnswerValue(row!.value, { ...context, questionId: 'q_other' })).toThrow();
  });

  it('reads legacy field-bound ciphertext and explicitly re-seals it to its row (#534)', () => {
    setTestKey();
    const legacy = sealJsonField('legacy answer', FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
    expect(openRegistrationAnswerValue(legacy, context)).toBe('legacy answer');
    const migrated = sealRegistrationAnswerValue(openRegistrationAnswerValue(legacy, context) as string, context.question.label, context);
    expect(openRegistrationAnswerValue(migrated, context)).toBe('legacy answer');
    expect(() => openRegistrationAnswerValue(migrated, { ...context, questionId: 'other' })).toThrow();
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
    const sealed = sealRegistrationAnswerValue(plain, 'Dietary requirements', context);
    expect(typeof sealed).toBe('object');
    const blob = (sealed as { sealed: string }).sealed;
    expect(isEncryptedSecret(blob)).toBe(true);
    expect(blob.startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(true);
    expect(JSON.stringify(sealed)).not.toContain('peanut');
    expect(openRegistrationAnswerValue(sealed, context)).toBe(plain);
  });

  it('does not seal non-sensitive answers', () => {
    setTestKey();
    const plain = 'XL';
    const stored = sealRegistrationAnswerValue(plain, 'T-shirt size', context);
    expect(stored).toBe('XL');
    expect(isEncryptedSecret(stored as string)).toBe(false);
  });

  it('dual-reads legacy plaintext sensitive answers', () => {
    setTestKey();
    expect(openRegistrationAnswerValue('Legacy gluten-free note', context)).toBe(
      'Legacy gluten-free note'
    );
    expect(openRegistrationAnswerValue(['dairy-free', 'nut-free'], context)).toEqual([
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
    expect(isEncryptedSecret((rows[0]!.value as { sealed: string }).sealed)).toBe(true);
    expect(openRegistrationAnswerValue(rows[0]!.value, context)).toBe('vegan');
    expect(rows[1]!.value).toBe('M');
  });

  it('stores plaintext when encryption key is unset (local/dev dual-write)', () => {
    const sealed = sealRegistrationAnswerValue(
      'kosher meals',
      'Meal / dietary needs', context
    );
    // sealJsonField without key returns plaintext JSON text for objects;
    // for strings it may return the string itself via sealSecret behavior.
    expect(openRegistrationAnswerValue(sealed, context)).toBe('kosher meals');
  });
});

describe('reserved answer prefix (#534)', () => {
  const context = { registrationId: 'reg_1', questionId: 'q_1', question: { label: 'T-shirt size' } };
  it('rejects unauthenticated ciphertext under a non-sensitive label', () => {
    expect(() => openRegistrationAnswerValue({ sealed: 'enc:v1:row:AAAA' }, context)).toThrow();
  });
  it.each(['Dietary requirements', 'T-shirt size'])('rejects reserved-prefix input for %s', label => {
    expect(() => toRegistrationAnswerCreateRows('reg_1', [{ questionId: 'q_1', value: 'enc:v1:AAAA' }], [{ id: 'q_1', label }]))
      .toThrow('Registration answers must not begin with enc:v1:.');
  });
});

it.each(['Preferences', ''])('reads authenticated answers after a question label becomes %s (#534)', label => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const stored = sealRegistrationAnswerValue('private answer', context.question.label, context);
  const renamed = { ...context, question: { label } };
  expect(openRegistrationAnswerValue(stored, renamed)).toBe('private answer');
  expect(openRegistrationAnswerForReport(stored, renamed)).toBe('private answer');
  const legacy = sealJsonField('legacy answer', FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
  expect(openRegistrationAnswerValue(legacy, renamed)).toBe('legacy answer');
});
it('marks malformed report cells without logging private data (#534)', () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  expect(openRegistrationAnswerForReport({ sealed: 'enc:v1:row:AAAA' }, context)).toBe('[unreadable answer — contact organizer]');
});
it.each(['', 'short'])('refuses unreadable report configuration: %s (#534)', key => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', key);
  expect(() => openRegistrationAnswerForReport({ sealed: 'enc:v1:row:AAAA' }, context)).toThrow(/SECRETS_ENCRYPTION_KEY/);
});
it('fails the report when authentication fails, including a rotated key (#534)', () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const stored = sealRegistrationAnswerValue('private answer', context.question.label, context);
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  expect(() => openRegistrationAnswerForReport(stored, context)).toThrow(/decrypt/);
});
it.each(['truncated', 'bit-flipped', 'wrong key', 'wrong row'])('classifies %s as authentication failure (#534)', kind => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const prefix = 'enc:v1:row:';
  const sealed = sealRegistrationAnswerValue('private answer long enough for truncation', context.question.label, context) as { sealed: string };
  let bytes = Buffer.from(sealed.sealed.slice(prefix.length), 'base64url');
  if (kind === 'truncated') bytes = bytes.subarray(0, bytes.length - 3);
  if (kind === 'bit-flipped') bytes[12] ^= 1;
  if (kind === 'wrong key') vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const row = kind === 'wrong row' ? { ...context, registrationId: 'other' } : context;
  expect(() => openRegistrationAnswerForReport({ sealed: prefix + bytes.toString('base64url') }, row)).toThrow(expect.objectContaining({ reason: 'authentication' }));
});
it('rejects noncanonical encoding as malformed even at normal blob length (#534)', () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const stored = sealRegistrationAnswerValue('private answer', context.question.label, context) as { sealed: string };
  expect(openRegistrationAnswerForReport({ sealed: stored.sealed + '!' }, context)).toBe('[unreadable answer — contact organizer]');
});

it.each(['T-shirt size', 'Meal choice', 'Dietary needs', 'Accessibility needs', ''])('authenticates writer formats and preserves legacy prefix text after relabeling to %s (#534)', label => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const renamed = { ...context, question: { label } };
  for (const plain of ['enc:v1:typed before encryption', 'enc:v1:row:AAAA', 'enc:v1:AAAA', 'enc:v1:' + Buffer.alloc(48).toString('base64url')]) {
    expect(openRegistrationAnswerValue(plain, renamed)).toBe(plain);
    expect(openRegistrationAnswerForReport(plain, renamed)).toBe(plain);
  }
  for (const stored of [sealJsonField('legacy answer', FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE), (sealRegistrationAnswerValue('legacy answer', 'Dietary needs', context) as { sealed: string }).sealed, sealRegistrationAnswerValue('legacy answer', 'Dietary needs', context)]) {
    expect(openRegistrationAnswerValue(stored, renamed)).toBe('legacy answer');
    expect(openRegistrationAnswerForReport(stored, renamed)).toBe('legacy answer');
  }
});

it('preserves legacy prefix text without encryption configuration (#534)', () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', '');
  for (const value of ['enc:v1:literal', 'enc:v1:row:literal']) expect(openRegistrationAnswerValue(value, context)).toBe(value);
});
