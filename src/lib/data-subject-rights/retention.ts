/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const COPIED_IDENTITY_RETENTION_NOTE = "COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject.";
export const PHONE_ONLY_RETENTION_NOTE = "PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it.";
export const UNVERIFIED_ACCOUNT_NOTE = "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope.";
export const UNSUPPORTED_ACCOUNT_NOTE = "UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure.";
export const COMBINED_ACCOUNT_NOTE = "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate.";
export const RETENTION_CODES = ["PHONE_ONLY_ROWS_RETAINED", "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED", "UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY", "COPIED_IDENTITY_ROWS_RETAINED"] as const;
export type RetentionCode = typeof RETENTION_CODES[number];
export type RetentionReason = RetentionCode | `${RetentionCode}; ${string}`;
/** Canonical order and unique, individually validated codes preserve the stored wire format. */
export function retentionReason(codes: readonly RetentionCode[]): RetentionReason | undefined {
  return RETENTION_CODES.filter(code => codes.includes(code)).join("; ") as RetentionReason || undefined;
}
export function isRetentionReason(value: unknown): value is RetentionReason {
  if (typeof value !== "string" || !value) return false;
  const codes = value.split("; ");
  return codes.every(code => RETENTION_CODES.includes(code as RetentionCode)) && retentionReason(codes as RetentionCode[]) === value;
}
export function retentionNote(reason: RetentionReason | undefined, fallback = ""): string {
  const codes = reason?.split("; ") ?? [];
  const account = codes.includes("UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED"), unsupported = codes.includes("UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY");
  const base = [codes.includes("PHONE_ONLY_ROWS_RETAINED") ? PHONE_ONLY_RETENTION_NOTE : "",
    account && unsupported ? COMBINED_ACCOUNT_NOTE : account ? UNVERIFIED_ACCOUNT_NOTE : unsupported ? UNSUPPORTED_ACCOUNT_NOTE : ""].filter(Boolean).join(" ") || fallback;
  return [base, codes.includes("COPIED_IDENTITY_ROWS_RETAINED") ? COPIED_IDENTITY_RETENTION_NOTE : ""].filter(Boolean).join(" ");
}
/** Closed combinations for historical ledger validation; no enumerated string product. */
export const RETENTION_REASONS = RETENTION_CODES.reduce<RetentionReason[]>((reasons, code) =>
  [...reasons, code, ...reasons.map(reason => `${reason}; ${code}` as RetentionReason)], []);
