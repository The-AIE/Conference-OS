/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportDataSubject } from "@/lib/data-subject-rights";
import { eraseDataSubject } from "@/lib/data-subject-rights/erasure-orchestration";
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
