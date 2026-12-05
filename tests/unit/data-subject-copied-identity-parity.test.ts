/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportDataSubject } from "@/lib/data-subject-rights";
import { eraseDataSubject } from "@/lib/data-subject-rights/erasure-orchestration";
import { volunteerErasedAlias } from "@/lib/data-subject-rights/alias";
import { database, email, fixture, policies } from "./erasure-pass-fixture";
import { exportDatabase, exportRow } from "../helpers/data-subject-export-db";
vi.mock("@/lib/identity/provider", async importOriginal => ({ ...await importOriginal<object>(),
 findUserIdsWithVerifiedEmail: vi.fn(async () => ["user_Ada"]), findVerifiedEmailsForUser: vi.fn(async () => [email]),
}));
beforeEach(() => vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "71".repeat(32)));
afterEach(() => vi.unstubAllEnvs());
const input = { subjectEmail: email, requestedByClerkId: "admin", confirm: true as const };
it.each(["VirtualRegistration", "ScholarshipApplication", "SessionSignup", "MediaRegistration", "BroadcastRecipient"])("export and erasure cover the same registration-owned rows for %s", async model => {
 const spec = policies.find(policy => policy.model === model)!;
 const name = ["SessionSignup", "BroadcastRecipient"].includes(model) ? "name" : "firstName";
 const parents = ["email", "account", "foreign"].map(owner => ({
  ...fixture("Registration", owner === "foreign").row, ...exportRow("Registration", owner === "foreign"), id: owner,
  email: owner === "email" ? email : `${owner}@example.test`, clerkUserId: owner === "account" ? "user_Ada" : null,
 }));
 const rows = ["email", "account", "direct", "foreign"].map(owner => ({
  ...fixture(model, owner === "foreign").row, ...exportRow(model, owner === "foreign"), id: owner,
  email: ["direct", "email"].includes(owner) ? email : `${owner}@example.test`, clerkUserId: null,
  registrationId: owner === "direct" ? "foreign" : owner, [name]: `Synthetic ${owner}`,
 }));
 const seed = { registration: parents, [spec.delegate]: rows };
 const exported = exportDatabase(seed);
 const bundle = (await exportDataSubject(exported.db, input)).bundle;
 expect(bundle.models[model].map(row => row[name]).sort()).toEqual(["Synthetic account", "Synthetic direct", "Synthetic email"]);
 expect(exported.rows(spec.delegate)).toEqual(rows);
 const erased = database(seed);
 expect((await eraseDataSubject(erased.db, input)).status).toBe("COMPLETED");
 expect(erased.calls.filter(call => call.delegate === spec.delegate && call.method === "updateMany")
  .map(call => (call.args.where as { id: string }).id).sort()).toEqual(["account", "direct", "email"]);
 for (const row of erased.rows(spec.delegate)) {
  if (row.id === "foreign") expect(row).toEqual(rows.find(before => before.id === row.id));
  else {
   expect(row[name]).toBe("Redacted");
   expect(row.email).not.toBe(rows.find(before => before.id === row.id)!.email);
  }
 }
});
it.each([
 ["VirtualRegistration", true], ["VirtualRegistration", false],
 ["BroadcastRecipient", true], ["BroadcastRecipient", false],
 ["CrmContact", true], ["CrmContact", false],
] as const)("wrong-row alias for %s reports retention only with an owned parent: %s", async (model, ownedParent) => {
 const spec = policies.find(policy => policy.model === model)!;
 const parent = { ...fixture("Registration").row, ...exportRow("Registration"), id: "parent" };
 const copy = { ...fixture(model).row, ...exportRow(model), id: "copy-row",
  email: volunteerErasedAlias(email, "different-row"), clerkUserId: null,
  ...(model === "CrmContact" ? {} : { registrationId: ownedParent ? parent.id : "foreign" }),
 };
 const seed = { registration: [parent], [spec.delegate]: [copy],
  crmContactLink: model === "CrmContact" && ownedParent
   ? [{ id: "link", contactId: copy.id, subjectId: parent.id, subjectKind: "REGISTRATION" }] : [],
 };
 const exported = exportDatabase(seed);
 const bundle = (await exportDataSubject(exported.db, input)).bundle;
 expect(bundle.models[model] ?? []).toEqual([]);
 expect(exported.rows(spec.delegate)).toEqual([copy]);
 const erased = database(seed);
 const result = await eraseDataSubject(erased.db, input);
 expect(result.status).toBe("COMPLETED");
 expect(erased.rows(spec.delegate)).toEqual([copy]);
 expect(erased.rows("crmContactLink")).toEqual(seed.crmContactLink);
 expect(result.reason).toBe(ownedParent ? "COPIED_IDENTITY_ROWS_RETAINED" : undefined);
 expect(erased.rows("dataSubjectRequest")[0].notes).toBe(ownedParent
  ? "Erasure completed after catalog verification. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject."
  : "Erasure completed after catalog verification.");
 expect(erased.rows("auditLog").at(-1)!.diff).toMatchObject({ status: "COMPLETED" });
 expect((erased.rows("auditLog").at(-1)!.diff as Record<string, unknown>).reason).toBe(result.reason);
});
