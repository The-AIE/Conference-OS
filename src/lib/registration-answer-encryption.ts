/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

/**
 * Encrypt sensitive registration answers on the server; registration-questions.ts provides the
 * client-safe classification rules.
 */

import {
  FIELD_AAD,
  isEncryptedSecret,
  SecretsEncryptionError,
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
  if ((Array.isArray(value) ? value : [value]).some(isEncryptedSecret)) {
    throw new SecretsEncryptionError("Registration answers must not begin with enc:v1:.");
  }
  if (!isSensitiveRegistrationQuestionLabel(questionLabel)) {
    return value;
  }
  return sealJsonField(value, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
}

export type RegistrationAnswerContext = {
  registrationId: string;
  questionId: string;
  question: { label: string };
};

/** Only classified sensitive answers may be decrypted. */
export function openRegistrationAnswerValue(stored: unknown, context: RegistrationAnswerContext): unknown {
  if (!isSensitiveRegistrationQuestionLabel(context.question.label)) return stored;
  return openJsonField(stored, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
}

/** Isolate a corrupt sensitive cell so reports and sync can process other rows. */
export function openRegistrationAnswerForReport(stored: unknown, context: RegistrationAnswerContext): unknown {
  try {
    return openRegistrationAnswerValue(stored, context);
  } catch {
    // Fail closed for this cell: never emit ciphertext or decryption details.
    return null;
  }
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
