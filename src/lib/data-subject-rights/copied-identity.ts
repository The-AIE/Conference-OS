/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { normalizeSubjectEmail, isAnonymizedEmail, subjectEmailLookupValues } from "./alias";
import { emailValueMatches } from "./redact";
import type { DataSubjectDb } from "./subject";

/** These children hold an independent identity; their registration key alone is insufficient. */
export const COPIED_REGISTRATION_MODELS: ReadonlySet<string> = new Set([
  "VirtualRegistration", "ScholarshipApplication", "SessionSignup", "MediaRegistration", "BroadcastRecipient",
]);
export type ParentEmails = Readonly<Record<string, string>>;
export type ContactRegistrations = Readonly<Record<string, readonly string[]>>;
export function copiedEmailMatches(email: unknown, parentEmail: unknown): boolean {
  return typeof email === "string" && typeof parentEmail === "string" &&
    email.trim().length > 0 && normalizeSubjectEmail(email) === normalizeSubjectEmail(parentEmail);
}
/** Continuity is valid only after this subject's terminal alias replaces the live parent email. */
export function parentIdentityEmail(current: unknown, previous: string | undefined, subjectEmail: string): string {
  if (typeof current !== "string") throw new Error("Invalid parent identity observation");
  return previous && isAnonymizedEmail(current) && emailValueMatches(current, subjectEmailLookupValues(subjectEmail)) ? previous : current;
}
/** Read only registration links; a purchaser contact still needs an email match. */
export async function readContactRegistrations(db: DataSubjectDb, registrationIds: readonly string[], onCandidate?: (model: string, id: string) => void): Promise<ContactRegistrations> {
  const result: Record<string, string[]> = {};
  const seen = new Set<string>();
  for (let offset = 0; offset < registrationIds.length; offset += 100) {
    const ids = registrationIds.slice(offset, offset + 100);
    let cursor: string | undefined;
    for (;;) {
      const rows = await db.crmContactLink.findMany({ where: { subjectKind: "REGISTRATION", subjectId: { in: ids } },
        orderBy: { id: "asc" }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
      if (!Array.isArray(rows) || rows.some(row => !row.id || row.id === cursor || row.subjectKind !== "REGISTRATION" || !ids.includes(row.subjectId))) throw new Error("Invalid contact ownership observation");
      for (const row of rows) {
        if (seen.has(row.id) || seen.size >= 5000) throw new Error("Invalid contact ownership observation");
        seen.add(row.id);
        onCandidate?.("CrmContactLink", row.id);
        (result[row.contactId] ??= []).push(row.subjectId);
      }
      if (rows.length < 100) break;
      cursor = rows[rows.length - 1].id;
    }
  }
  return result;
}
