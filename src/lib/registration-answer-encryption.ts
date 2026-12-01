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
  SECRETS_ENCRYPTION_PREFIX,
} from "@/lib/field-encryption";
import {
  isSensitiveRegistrationQuestionLabel,
  type RegistrationAnswerValue,
} from "@/lib/registration-questions";

/**
 * Seal a registration answer for persistence when the question is sensitive.
 * Non-sensitive answers pass through after reserved-prefix validation. When
 * SECRETS_ENCRYPTION_KEY is unset in local/dev, preserve the original JSON value.
 */
export function sealRegistrationAnswerValue(
  value: RegistrationAnswerValue,
  questionLabel: string,
  context: RegistrationAnswerContext
): RegistrationAnswerValue | { sealed: string } {
  if ((Array.isArray(value) ? value : [value]).some(isEncryptedSecret)) {
    throw new SecretsEncryptionError("Registration answers must not begin with enc:v1:.");
  }
  if (!isSensitiveRegistrationQuestionLabel(questionLabel)) {
    return value;
  }
  const sealed = sealJsonField(JSON.stringify(value), answerAad(context));
  return isEncryptedSecret(sealed)
    ? { sealed: ROW_PREFIX + sealed.slice(SECRETS_ENCRYPTION_PREFIX.length) } : value;
}

export type RegistrationAnswerContext = {
  registrationId: string;
  questionId: string;
};

// The explicit row marker prevents trying legacy AAD after a row-bound authentication failure.
const ROW_PREFIX = `${SECRETS_ENCRYPTION_PREFIX}row:`;
function answerAad(context: RegistrationAnswerContext): string {
  if (!context.registrationId || !context.questionId) {
    throw new SecretsEncryptionError("Registration answer encryption requires registration and question ids.");
  }
  return `${FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE}:${JSON.stringify([context.registrationId, context.questionId])}`;
}

/** The writer-only object distinguishes sealed rows from legacy user-entered prefix text. */
export function openRegistrationAnswerValue(stored: unknown, context: RegistrationAnswerContext): unknown {
  if (stored && typeof stored === "object" && !Array.isArray(stored) && "sealed" in stored) {
    const blob = (stored as { sealed: unknown }).sealed;
    if (typeof blob !== "string" || !blob.startsWith(ROW_PREFIX)) throw new SecretsEncryptionError("Invalid registration answer envelope", "malformed");
    return openJsonField(SECRETS_ENCRYPTION_PREFIX + blob.slice(ROW_PREFIX.length), answerAad(context));
  }
  // Legacy string formats have no metadata: only a valid GCM tag proves writer origin.
  const rowBound = typeof stored === "string" && stored.startsWith(ROW_PREFIX);
  const candidate = rowBound ? SECRETS_ENCRYPTION_PREFIX + stored.slice(ROW_PREFIX.length) : stored;
  if (typeof candidate !== "string" || !isEncryptedSecret(candidate)) return stored;
  const wire = candidate.slice(SECRETS_ENCRYPTION_PREFIX.length);
  const bytes = Buffer.from(wire, "base64url");
  if (bytes.length < 28 || bytes.toString("base64url") !== wire) return stored;
  try {
    return openJsonField(candidate, rowBound ? answerAad(context) : FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
  } catch (error) {
    // Without historical metadata a damaged legacy blob is indistinguishable from literal text.
    if (!(error instanceof SecretsEncryptionError) || error.reason === "key") throw error;
    return stored;
  }
}

/** Mark malformed cells; fail the report on key or authentication errors. */
export function openRegistrationAnswerForReport(stored: unknown, context: RegistrationAnswerContext): unknown {
  try {
    return openRegistrationAnswerValue(stored, context);
  } catch (error) {
    // Authentication failures cannot distinguish rotation from tampering: stop the run.
    if (!(error instanceof SecretsEncryptionError) || error.reason !== "malformed") throw error;
    return "[unreadable answer — contact organizer]";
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
  value: RegistrationAnswerValue | { sealed: string };
}> {
  const labelById = new Map(questions.map((q) => [q.id, q.label]));
  return values.map((answer) => ({
    registrationId,
    questionId: answer.questionId,
    value: sealRegistrationAnswerValue(
      answer.value,
      labelById.get(answer.questionId) ?? "",
      { registrationId, questionId: answer.questionId }
    ),
  }));
}
