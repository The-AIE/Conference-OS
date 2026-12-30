/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from 'vitest';
import type { PublicRegistrationQuestion } from '@/lib/registration-questions';
import { isSponsorTrainingChoice } from '@/lib/services/sponsor-claim-requirements';

vi.mock('@/lib/partner-pass-budget', () => ({ readSponsorPassBudget: vi.fn() }));

it.each([
  ['0x10', false], ['+7', false], ['1.', false], ['0b10', false], ['1e999', false],
  ['0', true], ['-1.5', true], ['.25', true], ['1.5', true], ['2e+3', true],
] as const)('checks a NUMBER condition against the numeric input grammar (%s)', (expected, allowed) => {
  const parent: PublicRegistrationQuestion = {
    id: 'hours', label: 'Hours', type: 'NUMBER', options: [], required: false, displayOrder: 0,
    helpText: null, ticketTypeIds: ['pass'], conditionalQuestionId: null, conditionalEquals: null,
  };
  const training: PublicRegistrationQuestion = {
    ...parent, id: 'training', label: 'Training', type: 'SELECT', options: ['East', 'West'],
    displayOrder: 1, required: true, conditionalQuestionId: parent.id, conditionalEquals: expected,
  };
  const questions = new Map([[parent.id, parent], [training.id, training]]);
  expect(isSponsorTrainingChoice(training, 'pass', questions)).toBe(allowed);
});
