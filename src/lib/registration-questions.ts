/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { isEncryptedSecret } from '@/lib/ciphertext-format';
import { normalizeSafeText, sanitizeFreeText } from '@/lib/input-security';

export type RegistrationAnswerValue = string | string[];
export type RegistrationAnswerInput = Record<string, RegistrationAnswerValue>;

/** Public registration free-text answers (TEXT / TEXTAREA). */
const REGISTRATION_ANSWER_MAX = 4_000;

export interface PublicRegistrationQuestion {
  id: string;
  label: string;
  helpText: string | null;
  type: 'TEXT' | 'TEXTAREA' | 'SELECT' | 'MULTISELECT' | 'CHECKBOX' | 'DATE' | 'NUMBER' | 'URL';
  options: string[];
  required: boolean;
  displayOrder: number;
  ticketTypeIds: string[];
  conditionalQuestionId: string | null;
  conditionalEquals: string | null;
}

export function questionAppliesToTicket(
  question: Pick<PublicRegistrationQuestion, "ticketTypeIds">,
  ticketTypeId: string
) {
  return question.ticketTypeIds.length === 0 || question.ticketTypeIds.includes(ticketTypeId);
}

export function isQuestionVisible(
  question: PublicRegistrationQuestion,
  answers: RegistrationAnswerInput,
  questions: PublicRegistrationQuestion[] = [],
  visited = new Set<string>()
) {
  if (!question.conditionalQuestionId) return true;
  if (visited.has(question.id)) return false;
  const parent = questions.find((candidate) => candidate.id === question.conditionalQuestionId);
  if (parent) {
    const nextVisited = new Set(visited).add(question.id);
    if (!isQuestionVisible(parent, answers, questions, nextVisited)) return false;
  }
  const parentValue = answers[question.conditionalQuestionId];
  const expected = question.conditionalEquals ?? '';
  return Array.isArray(parentValue)
    ? parentValue.includes(expected)
    : String(parentValue ?? '') === expected;
}

function hasValue(
  question: PublicRegistrationQuestion,
  value: RegistrationAnswerValue | undefined
) {
  if (question.type === 'CHECKBOX' && question.required) return value === 'true';
  return Array.isArray(value)
    ? value.some((entry) => entry.trim().length > 0)
    : typeof value === 'string' && value.trim().length > 0;
}

function isValidValue(
  question: PublicRegistrationQuestion,
  value: RegistrationAnswerValue
) {
  if (question.type === 'MULTISELECT') {
    return Array.isArray(value) && value.length <= 50 &&
      value.every((entry) => question.options.includes(entry));
  }
  if (Array.isArray(value)) return false;
  // Free-text answers: strip controls/null bytes; other types just trim.
  const normalized =
    question.type === 'TEXT' || question.type === 'TEXTAREA'
      ? normalizeSafeText(value)
      : sanitizeFreeText(value);
  if (normalized.length > REGISTRATION_ANSWER_MAX) return false;
  if (question.type === 'SELECT') return question.options.includes(normalized);
  if (question.type === 'CHECKBOX') return normalized === 'true' || normalized === 'false';
  if (question.type === 'NUMBER') return normalized !== '' && Number.isFinite(Number(normalized));
  if (question.type === 'DATE') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return false;
    const parsed = new Date(`${normalized}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === normalized;
  }
  if (question.type === 'URL') {
    try {
      const parsed = new URL(normalized);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }
  return normalized.length <= REGISTRATION_ANSWER_MAX;
}

/**
 * Normalize a registration answer for storage after validation succeeds.
 * Free-text types get control-char stripping; others are trimmed.
 */
function normalizeRegistrationAnswerValue(
  question: PublicRegistrationQuestion,
  value: RegistrationAnswerValue
): RegistrationAnswerValue {
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeFreeText(entry));
  }
  if (question.type === 'TEXT' || question.type === 'TEXTAREA') {
    return normalizeSafeText(value);
  }
  return sanitizeFreeText(value);
}

export type RegistrationAnswerValidation =
  | { ok: true; values: Array<{ questionId: string; value: RegistrationAnswerValue }> }
  | { ok: false; error: string };

export function validateRegistrationAnswers(
  questions: PublicRegistrationQuestion[],
  ticketTypeId: string,
  answers: RegistrationAnswerInput
): RegistrationAnswerValidation {
  const applicable = questions.filter((question) =>
    questionAppliesToTicket(question, ticketTypeId)
  );
  const allowedIds = new Set(applicable.map((question) => question.id));
  if (Object.keys(answers).some((questionId) => !allowedIds.has(questionId))) {
    return { ok: false, error: 'Registration answers contain an unknown question' };
  }

  const values: Array<{ questionId: string; value: RegistrationAnswerValue }> = [];
  for (const question of applicable) {
    if (!isQuestionVisible(question, answers, applicable)) continue;
    const value = answers[question.id];
    if (!hasValue(question, value)) {
      if (question.required) return { ok: false, error: `Answer “${question.label}”` };
      continue;
    }
    if (!isValidValue(question, value!)) {
      return { ok: false, error: `Enter a valid answer for “${question.label}”` };
    }
    const normalized = normalizeRegistrationAnswerValue(question, value!);
    if ((Array.isArray(normalized) ? normalized : [normalized]).some(isEncryptedSecret)) {
      return { ok: false, error: `Enter a valid answer for “${question.label}”` };
    }
    values.push({
      questionId: question.id,
      value: normalized,
    });
  }
  return { ok: true, values };
}

// Dietary + accessibility question labels — same spirit as special-needs roster
// categorization, but t-shirt sizes are intentionally NOT sealed (low sensitivity).
const SENSITIVE_DIETARY =
  /\b(diet\w*|meal\w*|food\w*|allerg\w*|vegan|vegetarian|kosher|halal|gluten\w*|lactose\w*)\b/i;
const SENSITIVE_ACCESSIBILITY =
  /\b(accessib\w*|ada\b|wheelchair|mobility|asl|accommodat\w*|assistive|service\s*animal|hearing|vision)\b/i;

/**
 * Classify dietary and accessibility registration answers as sensitive data that must be encrypted
 * at rest.
 */
export function isSensitiveRegistrationQuestionLabel(
  label: string | null | undefined
): boolean {
  if (!label) return false;
  return SENSITIVE_DIETARY.test(label) || SENSITIVE_ACCESSIBILITY.test(label);
}
