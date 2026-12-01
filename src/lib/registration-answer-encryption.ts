/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

/**
 * Encrypt sensitive registration answers on the server; registration-questions.ts provides the
 * client-safe classification rules.
 */

import { logWarn } from "@/lib/logger";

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
  context: Pick<RegistrationAnswerContext, "registrationId" | "questionId">
): string | RegistrationAnswerValue {
  if ((Array.isArray(value) ? value : [value]).some(isEncryptedSecret)) {
    throw new SecretsEncryptionError("Registration answers must not begin with enc:v1:.");
  }
  if (!isSensitiveRegistrationQuestionLabel(questionLabel)) {
    return value;
  }
  const sealed = sealJsonField(JSON.stringify(value), answerAad(context));
  return isEncryptedSecret(sealed)
    ? ROW_PREFIX + sealed.slice(SECRETS_ENCRYPTION_PREFIX.length) : value;
}

export type RegistrationAnswerContext = {
  registrationId: string;
  questionId: string;
  question: { label: string };
};

// The explicit row marker prevents trying legacy AAD after a row-bound authentication failure.
const ROW_PREFIX = `${SECRETS_ENCRYPTION_PREFIX}row:`;
function answerAad(context: Pick<RegistrationAnswerContext, "registrationId" | "questionId">): string {
  if (!context.registrationId || !context.questionId) {
    throw new SecretsEncryptionError("Registration answer encryption requires registration and question ids.");
  }
  return `${FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE}:${JSON.stringify([context.registrationId, context.questionId])}`;
}

/** Only classified sensitive answers may be decrypted. */
export function openRegistrationAnswerValue(stored: unknown, context: RegistrationAnswerContext): unknown {
  if (!isSensitiveRegistrationQuestionLabel(context.question.label)) {
    if (typeof stored === "string" && isEncryptedSecret(stored)) {
      throw new SecretsEncryptionError("Encrypted registration answer requires a sensitive question label.");
    }
    return stored;
  }
  if (typeof stored === "string" && stored.startsWith(ROW_PREFIX)) {
    return openJsonField(SECRETS_ENCRYPTION_PREFIX + stored.slice(ROW_PREFIX.length), answerAad(context));
  }
  // Compatibility only: existing field-bound blobs remain readable until explicitly re-sealed.
  return openJsonField(stored, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
}

/** Isolate a corrupt sensitive cell so reports and sync can process other rows. */
export function openRegistrationAnswerForReport(stored: unknown, context: RegistrationAnswerContext): unknown {
  try {
    return openRegistrationAnswerValue(stored, context);
  } catch {
    // Fixed diagnostic only: no answer, subject identifiers, or exception details.
    logWarn("Registration answer unreadable; report cell omitted.");
    return null;
  }
}

/** Re-seal a trusted persisted answer with row-bound AAD; never call with request input. */
export function resealRegistrationAnswerValue(stored: unknown, context: RegistrationAnswerContext): string | RegistrationAnswerValue {
  const opened = openRegistrationAnswerValue(stored, context);
  if (!(typeof opened === "string" || (Array.isArray(opened) && opened.every(v => typeof v === "string")))) {
    throw new SecretsEncryptionError("Stored registration answer is not a string or string array.");
  }
  return sealRegistrationAnswerValue(opened, context.question.label, context);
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
      labelById.get(answer.questionId) ?? "",
      { registrationId, questionId: answer.questionId }
    ),
  }));
}
