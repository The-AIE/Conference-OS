/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

/**
 * Server-only seal/open for Lead contact PII (#1120).
 * Same AES-256-GCM wire format as EventSponsor.contractUrl
 * (`field-encryption` / #95).
 *
 * Untrusted capture input is sealed with encryptField (always-plaintext
 * input). Never sealSecret / sealField — those treat `enc:v1:` as existing
 * ciphertext, decrypt, and re-encrypt (cross-tenant decryption oracle).
 *
 * AAD is `${FIELD_AAD.LEAD_*}:${eventId}` via bindLeadFieldAad. Field-only
 * AAD was never used in production (operator backfill has not run); open
 * does not fall back to the unbound catalog string.
 *
 * Callers must normalize (trim, email lowercase) BEFORE sealing so the
 * decrypted value is the normalized form CRM matching depends on.
 */

import {
  FIELD_AAD,
  SecretsEncryptionError,
  bindLeadFieldAad,
  encryptField,
  isEncryptedSecret,
  isSecretsEncryptionConfigured,
  openField,
} from "@/lib/field-encryption";

/** Submitted contact values matching this must be rejected at the API boundary. */
export const UNTRUSTED_CIPHERTEXT_INPUT = /^enc:v1:/;

/**
 * Explicit local/dev escape hatch for Lead PII writes when the key is
 * missing. Never set in production. Do not reuse
 * ALLOW_MISSING_SECRETS_ENCRYPTION_KEY (that only bypasses the boot guard).
 */
export const ALLOW_PLAINTEXT_PII_DEV = "ALLOW_PLAINTEXT_PII_DEV";

export type LeadContactFields = {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  companyName?: string | null;
  jobTitle?: string | null;
};

const LEAD_CONTACT_FIELD_NAMES = [
  "firstName",
  "lastName",
  "email",
  "companyName",
  "jobTitle",
] as const;

export function isUntrustedCiphertextInput(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return (
    UNTRUSTED_CIPHERTEXT_INPUT.test(value) ||
    UNTRUSTED_CIPHERTEXT_INPUT.test(value.trim())
  );
}

/** True when any submitted contact field looks like `enc:v1:` ciphertext. */
export function leadContactContainsCiphertextInput(
  contact: LeadContactFields,
): boolean {
  return LEAD_CONTACT_FIELD_NAMES.some((name) =>
    isUntrustedCiphertextInput(contact[name]),
  );
}

function allowPlaintextPiiDev(): boolean {
  return process.env[ALLOW_PLAINTEXT_PII_DEV] === "1";
}

/**
 * Seal untrusted caller-controlled PII. Always treats `value` as plaintext
 * (encryptField semantics) — never sealSecret's ciphertext re-encrypt path.
 *
 * PII writes fail closed when the key is missing unless
 * ALLOW_PLAINTEXT_PII_DEV=1 (local/dev only).
 */
function sealUntrustedLeadField(
  value: string | null | undefined,
  aad: string,
): string | null {
  if (value == null) return null;
  if (value === "") return "";
  if (!isSecretsEncryptionConfigured()) {
    if (allowPlaintextPiiDev()) {
      return value;
    }
    throw new SecretsEncryptionError(
      "SECRETS_ENCRYPTION_KEY is not set; refusing to persist Lead contact PII as plaintext. Set the key, or ALLOW_PLAINTEXT_PII_DEV=1 for local/dev only.",
    );
  }
  return encryptField(value, aad);
}

function openLeadStoredField(
  stored: string | null | undefined,
  fieldAad: string,
  tenantId?: string,
): string | null {
  if (stored == null) return null;
  if (stored === "") return "";
  if (!isEncryptedSecret(stored)) {
    return stored;
  }
  if (!tenantId?.trim()) {
    throw new SecretsEncryptionError(
      "Opening a sealed Lead contact field requires the event tenant identifier",
    );
  }
  return openField(stored, bindLeadFieldAad(fieldAad, tenantId));
}

/** Seal a captured first name under the event-bound AAD. */
export function sealLeadFirstName(
  value: string | null | undefined,
  tenantId: string,
): string | null {
  return sealUntrustedLeadField(
    value,
    bindLeadFieldAad(FIELD_AAD.LEAD_FIRST_NAME, tenantId),
  );
}

/** Seal a captured last name under the event-bound AAD. */
export function sealLeadLastName(
  value: string | null | undefined,
  tenantId: string,
): string | null {
  return sealUntrustedLeadField(
    value,
    bindLeadFieldAad(FIELD_AAD.LEAD_LAST_NAME, tenantId),
  );
}

/** Seal a captured email under the event-bound AAD. */
export function sealLeadEmail(
  value: string | null | undefined,
  tenantId: string,
): string | null {
  return sealUntrustedLeadField(
    value,
    bindLeadFieldAad(FIELD_AAD.LEAD_EMAIL, tenantId),
  );
}

/** Seal a captured company name under the event-bound AAD. */
export function sealLeadCompanyName(
  value: string | null | undefined,
  tenantId: string,
): string | null {
  return sealUntrustedLeadField(
    value,
    bindLeadFieldAad(FIELD_AAD.LEAD_COMPANY_NAME, tenantId),
  );
}

/** Seal a captured job title under the event-bound AAD. */
export function sealLeadJobTitle(
  value: string | null | undefined,
  tenantId: string,
): string | null {
  return sealUntrustedLeadField(
    value,
    bindLeadFieldAad(FIELD_AAD.LEAD_JOB_TITLE, tenantId),
  );
}

/**
 * Open a stored Lead.firstName. Dual-read: enc:v1: decrypts under the
 * event-bound AAD; legacy plaintext passes through.
 */
export function openLeadFirstName(
  stored: string | null | undefined,
  tenantId?: string,
): string | null {
  return openLeadStoredField(stored, FIELD_AAD.LEAD_FIRST_NAME, tenantId);
}

/**
 * Open a stored Lead.lastName. Dual-read: enc:v1: decrypts under the
 * event-bound AAD; legacy plaintext passes through.
 */
export function openLeadLastName(
  stored: string | null | undefined,
  tenantId?: string,
): string | null {
  return openLeadStoredField(stored, FIELD_AAD.LEAD_LAST_NAME, tenantId);
}

/**
 * Open a stored Lead.email. Dual-read: enc:v1: decrypts under the
 * event-bound AAD; legacy plaintext passes through.
 */
export function openLeadEmail(
  stored: string | null | undefined,
  tenantId?: string,
): string | null {
  return openLeadStoredField(stored, FIELD_AAD.LEAD_EMAIL, tenantId);
}

/**
 * Open a stored Lead.companyName. Dual-read: enc:v1: decrypts under the
 * event-bound AAD; legacy plaintext passes through.
 */
export function openLeadCompanyName(
  stored: string | null | undefined,
  tenantId?: string,
): string | null {
  return openLeadStoredField(stored, FIELD_AAD.LEAD_COMPANY_NAME, tenantId);
}

/**
 * Open a stored Lead.jobTitle. Dual-read: enc:v1: decrypts under the
 * event-bound AAD; legacy plaintext passes through.
 */
export function openLeadJobTitle(
  stored: string | null | undefined,
  tenantId?: string,
): string | null {
  return openLeadStoredField(stored, FIELD_AAD.LEAD_JOB_TITLE, tenantId);
}

/**
 * Seal the five Lead contact columns for persistence. Normalize first.
 * null/'' pass through unsealed (encryptField empty-string semantics).
 */
export function sealLeadContactFields<T extends LeadContactFields>(
  contact: T,
  tenantId: string,
): T {
  return {
    ...contact,
    firstName: sealLeadFirstName(contact.firstName, tenantId),
    lastName: sealLeadLastName(contact.lastName, tenantId),
    email: sealLeadEmail(contact.email, tenantId),
    companyName: sealLeadCompanyName(contact.companyName, tenantId),
    jobTitle: sealLeadJobTitle(contact.jobTitle, tenantId),
  };
}

/**
 * Open the five Lead contact columns on a stored row (and leave other
 * fields). Dual-read: enc:v1: blobs decrypt under the event-bound AAD;
 * legacy plaintext passes through unchanged. `tenantId` is required to
 * open sealed values (optional only so already-opened plaintext rows
 * can pass through).
 */
export function withOpenedLeadContactFields<T extends LeadContactFields>(
  row: T,
  tenantId?: string,
): T {
  return {
    ...row,
    firstName: openLeadFirstName(row.firstName, tenantId),
    lastName: openLeadLastName(row.lastName, tenantId),
    email: openLeadEmail(row.email, tenantId),
    companyName: openLeadCompanyName(row.companyName, tenantId),
    jobTitle: openLeadJobTitle(row.jobTitle, tenantId),
  };
}
