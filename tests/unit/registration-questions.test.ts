/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  isQuestionVisible,
  validateRegistrationAnswers,
  type PublicRegistrationQuestion,
} from '@/lib/registration-questions';

const question = (
  overrides: Partial<PublicRegistrationQuestion> = {}
): PublicRegistrationQuestion => ({
  id: 'q1',
  label: 'Operating system',
  helpText: null,
  type: 'SELECT',
  options: ['macOS', 'Windows'],
  required: true,
  displayOrder: 0,
  ticketTypeIds: [],
  conditionalQuestionId: null,
  conditionalEquals: null,
  ...overrides,
});

describe('registration question validation', () => {
  it('requires visible required questions and validates configured options', () => {
    expect(validateRegistrationAnswers([question()], 'ticket', {})).toEqual({
      ok: false,
      error: 'Answer “Operating system”',
    });
    expect(validateRegistrationAnswers([question()], 'ticket', { q1: 'Linux' }).ok).toBe(false);
    expect(validateRegistrationAnswers([question()], 'ticket', { q1: 'macOS' })).toEqual({
      ok: true,
      values: [{ questionId: 'q1', value: 'macOS' }],
    });
  });

  it('skips hidden conditional questions', () => {
    const child = question({
      id: 'q2',
      label: 'Laptop OS',
      conditionalQuestionId: 'q1',
      conditionalEquals: 'Yes',
    });
    expect(isQuestionVisible(child, { q1: 'No' })).toBe(false);
    expect(validateRegistrationAnswers([question({ type: 'TEXT', options: [] }), child], 'ticket', {
      q1: 'No',
    }).ok).toBe(true);
  });

  it('keeps nested conditions hidden when an ancestor is hidden', () => {
    const root = question({ id: 'root', type: 'TEXT', options: [], required: false });
    const parent = question({
      id: 'parent', type: 'TEXT', options: [], required: false,
      conditionalQuestionId: 'root', conditionalEquals: 'show',
    });
    const child = question({
      id: 'child', type: 'TEXT', options: [],
      conditionalQuestionId: 'parent', conditionalEquals: 'yes',
    });
    const questions = [root, parent, child];
    const staleAnswers = { root: 'hide', parent: 'yes', child: 'stale' };
    expect(isQuestionVisible(child, staleAnswers, questions)).toBe(false);
    expect(validateRegistrationAnswers(questions, 'ticket', staleAnswers)).toEqual({
      ok: true,
      values: [{ questionId: 'root', value: 'hide' }],
    });
  });

  it('rejects answers for another ticket or unknown questions', () => {
    const scoped = question({ ticketTypeIds: ['vip'] });
    expect(validateRegistrationAnswers([scoped], 'general', { q1: 'macOS' }).ok).toBe(false);
    expect(validateRegistrationAnswers([scoped], 'general', {}).ok).toBe(true);
  });

  it('requires an explicit true value for required checkboxes', () => {
    const consent = question({ type: 'CHECKBOX', options: [] });
    expect(validateRegistrationAnswers([consent], 'ticket', { q1: 'false' }).ok).toBe(false);
    expect(validateRegistrationAnswers([consent], 'ticket', { q1: 'true' }).ok).toBe(true);
  });

  it('rejects impossible dates and oversized answers', () => {
    const date = question({ type: 'DATE', options: [] });
    const text = question({ id: 'q2', type: 'TEXT', options: [], required: false });
    expect(validateRegistrationAnswers([date], 'ticket', { q1: '2026-02-30' }).ok).toBe(false);
    expect(validateRegistrationAnswers([text], 'ticket', { q2: 'x'.repeat(4001) }).ok).toBe(false);
  });

  it('limits multiselect answers to configured options and 50 values', () => {
    const options = Array.from({ length: 51 }, (_, index) => `Option ${index}`);
    const multi = question({ type: 'MULTISELECT', options });
    expect(validateRegistrationAnswers([multi], 'ticket', { q1: options }).ok).toBe(false);
    expect(validateRegistrationAnswers([multi], 'ticket', { q1: options.slice(0, 50) }).ok).toBe(true);
  });
});

it.each(['enc:v1:AAAA', '  enc:v1:AAAA  ', '\u0000enc:v1:AAAA'])('rejects normalized reserved text through field validation: %s (#534)', value => {
  expect(validateRegistrationAnswers([question({ type: 'TEXT', options: [] })], 'ticket', { q1: value }))
    .toEqual({ ok: false, error: 'Enter a valid answer for “Operating system”' });
});
it('rejects a reserved multiselect option through field validation (#534)', () => {
  expect(validateRegistrationAnswers([question({ type: 'MULTISELECT', options: ['enc:v1:AAAA'] })], 'ticket', { q1: ['enc:v1:AAAA'] }))
    .toEqual({ ok: false, error: 'Enter a valid answer for “Operating system”' });
});

it('cannot submit a writer envelope through public answer validation (#534)', () => {
  const q1 = { sealed: 'enc:v1:row:AAAA' } as unknown as string;
  expect(validateRegistrationAnswers([question()], 'ticket', { q1 })).toEqual({ ok: false, error: 'Answer “Operating system”' });
  expect(validateRegistrationAnswers([question({ required: false })], 'ticket', { q1 })).toEqual({ ok: true, values: [] });
});
