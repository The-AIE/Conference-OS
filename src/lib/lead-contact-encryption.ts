/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

/**
 * Server-only seal/open for Lead contact PII (#1120).
 * Same AES-256-GCM wire format and dual-read/dual-write as
 * EventSponsor.contractUrl (`field-encryption` / #95).
 *
 * Callers must normalize (trim, email lowercase) BEFORE sealing so the
 * decrypted value is the normalized form CRM matching depends on.
 */

import {
  FIELD_AAD,
  openField,
  sealField,
} from "@/lib/field-encryption";

export type LeadContactFields = {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  companyName?: string | null;
  jobTitle?: string | null;
};

/** Seal a captured first name. Dual-write: plaintext when the key is unset. */
export function sealLeadFirstName(
  value: string | null | undefined,
): string | null {
  return sealField(value, FIELD_AAD.LEAD_FIRST_NAME);
}

/** Seal a captured last name. Dual-write: plaintext when the key is unset. */
export function sealLeadLastName(
  value: string | null | undefined,
): string | null {
  return sealField(value, FIELD_AAD.LEAD_LAST_NAME);
}

/** Seal a captured email. Dual-write: plaintext when the key is unset. */
export function sealLeadEmail(
  value: string | null | undefined,
): string | null {
  return sealField(value, FIELD_AAD.LEAD_EMAIL);
}

/** Seal a captured company name. Dual-write: plaintext when the key is unset. */
export function sealLeadCompanyName(
  value: string | null | undefined,
): string | null {
  return sealField(value, FIELD_AAD.LEAD_COMPANY_NAME);
}

/** Seal a captured job title. Dual-write: plaintext when the key is unset. */
export function sealLeadJobTitle(
  value: string | null | undefined,
): string | null {
  return sealField(value, FIELD_AAD.LEAD_JOB_TITLE);
}

/**
 * Open a stored Lead.firstName. Dual-read: enc:v1: decrypts; legacy
 * plaintext passes through.
 */
export function openLeadFirstName(
  stored: string | null | undefined,
): string | null {
  return openField(stored, FIELD_AAD.LEAD_FIRST_NAME);
}

/**
 * Open a stored Lead.lastName. Dual-read: enc:v1: decrypts; legacy
 * plaintext passes through.
 */
export function openLeadLastName(
  stored: string | null | undefined,
): string | null {
  return openField(stored, FIELD_AAD.LEAD_LAST_NAME);
}

/**
 * Open a stored Lead.email. Dual-read: enc:v1: decrypts; legacy
 * plaintext passes through.
 */
export function openLeadEmail(
  stored: string | null | undefined,
): string | null {
  return openField(stored, FIELD_AAD.LEAD_EMAIL);
}

/**
 * Open a stored Lead.companyName. Dual-read: enc:v1: decrypts; legacy
 * plaintext passes through.
 */
export function openLeadCompanyName(
  stored: string | null | undefined,
): string | null {
  return openField(stored, FIELD_AAD.LEAD_COMPANY_NAME);
}

/**
 * Open a stored Lead.jobTitle. Dual-read: enc:v1: decrypts; legacy
 * plaintext passes through.
 */
export function openLeadJobTitle(
  stored: string | null | undefined,
): string | null {
  return openField(stored, FIELD_AAD.LEAD_JOB_TITLE);
}

/**
 * Seal the five Lead contact columns for persistence. Normalize first.
 * null/'' pass through unsealed (sealField semantics).
 */
export function sealLeadContactFields<T extends LeadContactFields>(
  contact: T,
): T {
  return {
    ...contact,
    firstName: sealLeadFirstName(contact.firstName),
    lastName: sealLeadLastName(contact.lastName),
    email: sealLeadEmail(contact.email),
    companyName: sealLeadCompanyName(contact.companyName),
    jobTitle: sealLeadJobTitle(contact.jobTitle),
  };
}

/**
 * Open the five Lead contact columns on a stored row (and leave other
 * fields). Dual-read: enc:v1: blobs decrypt under their field AAD;
 * legacy plaintext passes through unchanged.
 */
export function withOpenedLeadContactFields<T extends LeadContactFields>(
  row: T,
): T {
  return {
    ...row,
    firstName: openLeadFirstName(row.firstName),
    lastName: openLeadLastName(row.lastName),
    email: openLeadEmail(row.email),
    companyName: openLeadCompanyName(row.companyName),
    jobTitle: openLeadJobTitle(row.jobTitle),
  };
}
