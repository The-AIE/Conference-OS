/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { isAnonymizedEmail, subjectEmailLookupValues, parseErasedAlias, derivedErasedAlias, volunteerErasedAlias } from "./alias";
import { emailValueMatches } from "./redact";
import { readAll } from "./paged-scan";
import type { DataSubjectDb } from "./subject";

/** These children hold an independent identity; their registration key alone is insufficient. */
export const COPIED_REGISTRATION_MODELS: ReadonlySet<string> = new Set([
  "VirtualRegistration", "ScholarshipApplication", "SessionSignup", "MediaRegistration", "BroadcastRecipient",
]);
export type ParentEmails = Readonly<Record<string, string>>;
export type ContactRegistrations = Readonly<Record<string, readonly string[]>>;
export function copiedEmailMatches(email: unknown, parentEmail: unknown, rowId?: string): boolean {
  if (typeof parentEmail !== "string" || !parentEmail.trim()) return false;
  if (emailValueMatches(email, [parentEmail])) return true;
  if (typeof email !== "string" || !email.trim() || !isAnonymizedEmail(parentEmail)) return false;
  // Recover only through an owned parent, by reproducing its exact erased mailbox.
  if (!isAnonymizedEmail(email)) return emailValueMatches(parentEmail, subjectEmailLookupValues(email));
  return !!rowId && parseErasedAlias(parentEmail)?.kind === "keyed" &&
    emailValueMatches(email, [derivedErasedAlias(parentEmail, rowId)]);
}
/** Continuity is valid only after this subject's terminal alias replaces the live parent email. */
export function parentIdentityEmail(current: unknown, previous: string | undefined, subjectEmail: string, rowId?: string): string {
  if (typeof current !== "string") throw new Error("Invalid parent identity observation");
  return previous && isAnonymizedEmail(current) && emailValueMatches(current, [...subjectEmailLookupValues(subjectEmail), ...(rowId && !isAnonymizedEmail(subjectEmail) ? [volunteerErasedAlias(subjectEmail, rowId)] : [])]) ? previous : current;
}
/** Read only registration links; a purchaser contact still needs an email match. */
export async function readContactRegistrations(db: DataSubjectDb, registrationIds: readonly string[], onCandidate?: (model: string, id: string) => void): Promise<ContactRegistrations> {
  const result: Record<string, string[]> = {};
  const seen = new Set<string>();
  for (let offset = 0; offset < registrationIds.length; offset += 100) {
    const ids = registrationIds.slice(offset, offset + 100);
    await readAll({ findMany: args => db.crmContactLink.findMany(args as Parameters<DataSubjectDb["crmContactLink"]["findMany"]>[0]) }, { model: "CrmContactLink" },
      { subjectKind: "REGISTRATION", subjectId: { in: ids } }, row => {
        if (row.subjectKind !== "REGISTRATION" || typeof row.subjectId !== "string" || !ids.includes(row.subjectId) || typeof row.contactId !== "string") throw new Error("Invalid contact ownership observation");
        if (seen.has(row.id) || seen.size >= 5000) throw new Error("Invalid contact ownership observation");
        seen.add(row.id);
        onCandidate?.("CrmContactLink", row.id);
        (result[row.contactId] ??= []).push(row.subjectId);
        return false;
      });
  }
  return result;
}
