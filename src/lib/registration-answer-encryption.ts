/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

/**
 * Server-only seal/open for sensitive registration answers (#95 / I-14).
 * Classification lives in registration-questions (client-safe); crypto stays here.
 */

import {
  FIELD_AAD,
  openJsonField,
  sealJsonField,
} from "@/lib/field-encryption";
import {
  isSensitiveRegistrationQuestionLabel,
  type RegistrationAnswerValue,
} from "@/lib/registration-questions";

/**
 * Seal a registration answer for persistence when the question is sensitive.
 * Non-sensitive answers and empty values pass through. Dual-write: when
 * SECRETS_ENCRYPTION_KEY is unset, sealJsonField stores plaintext JSON text
 * (same local/dev behavior as other field-encryption writers).
 */
export function sealRegistrationAnswerValue(
  value: RegistrationAnswerValue,
  questionLabel: string
): string | RegistrationAnswerValue {
  if (!isSensitiveRegistrationQuestionLabel(questionLabel)) {
    return value;
  }
  return sealJsonField(value, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
}

/**
 * Open a stored RegistrationAnswer.value for application use. Dual-read:
 * enc:v1: blobs decrypt under REGISTRATION_ANSWER_SENSITIVE; legacy plaintext
 * JSON / structured Json pass through unchanged.
 */
export function openRegistrationAnswerValue(stored: unknown): unknown {
  return openJsonField(stored, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
}

/**
 * Map validated answer values into createMany rows, sealing sensitive ones.
 */
export function toRegistrationAnswerCreateRows(
  registrationId: string,
  values: Array<{ questionId: string; value: RegistrationAnswerValue }>,
  questions: Array<{ id: string; label: string }>
): Array<{
  registrationId: string;
  questionId: string;
  value: string | RegistrationAnswerValue;
}> {
  const labelById = new Map(questions.map((q) => [q.id, q.label]));
  return values.map((answer) => ({
    registrationId,
    questionId: answer.questionId,
    value: sealRegistrationAnswerValue(
      answer.value,
      labelById.get(answer.questionId) ?? ""
    ),
  }));
}
