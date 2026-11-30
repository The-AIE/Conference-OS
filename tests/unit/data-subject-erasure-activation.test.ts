/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eraseDataSubject, exportDataSubject } from "@/lib/data-subject-rights";
import { EXPORT_POLICIES } from "@/lib/data-subject-rights/export-fields";
import { findUserIdsWithVerifiedEmail } from "@/lib/identity/provider";
import { database, email, fixture, policies } from "./erasure-pass-fixture";
import { exportDatabase, exportRow } from "../helpers/data-subject-export-db";
vi.mock("@/lib/identity/provider", async importOriginal => ({ ...await importOriginal<object>(),
 findUserIdsWithVerifiedEmail: vi.fn(async () => ["user_Ada"]), findVerifiedEmailsForUser: vi.fn(async () => [email]),
}));
beforeEach(() => vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "71".repeat(32)));
afterEach(() => vi.unstubAllEnvs());
const input = { subjectEmail: email, requestedByClerkId: "admin", confirm: true as const };
it("the public entry erases catalog-only rows and records verified completion", async () => {
 const state = database({ newsletterSubscriber: [fixture("NewsletterSubscriber").row] });
 await eraseDataSubject(state.db, { subjectEmail: email, requestedByClerkId: "admin", confirm: true });
 expect(state.rows("newsletterSubscriber")[0]).toMatchObject(fixture("NewsletterSubscriber").terminal);
 expect(state.rows("domainEvent")[0]).toMatchObject({ name: "data_subject.erasure_verified", payload: { status: "COMPLETED", pass: 1, verifiedAt: expect.any(String) } });
});

it.each(policies.map(spec => spec.model))("public erasure verifies %s, preserves its neighbour and reruns without product writes", async model => {
 const spec = policies.find(spec => spec.model === model)!;
 const parents: Record<string, string> = { registration: "Registration", cfp: "CfpSubmission", volunteer: "VolunteerProfile", contact: "CrmContact" };
 const selected = new Set([model, ...(spec.id ?? []).map(([, anchor]) => parents[anchor])]);
 const state = database(Object.fromEntries(policies.map(policy => [policy.delegate,
  selected.has(policy.model) ? [fixture(policy.model).row, fixture(policy.model, true).row] : [],
 ])));
 const before = structuredClone(state.rows(spec.delegate));
 await eraseDataSubject(state.db, input);
 expect(state.rows(spec.delegate).find(row => row.id === "subject")).toEqual({ ...before[0], ...fixture(model).terminal });
 expect(state.rows(spec.delegate).find(row => row.id === "neighbor")).toEqual(before[1]);
 expect(state.rows("dataSubjectRequest")[0]).toMatchObject({ status: "COMPLETED", activeErasureKey: null });
 const terminal = structuredClone(state.rows(spec.delegate).filter(row => ["subject", "neighbor"].includes(String(row.id))));
 const start = state.calls.length;
 expect((await eraseDataSubject(state.db, input)).alreadyErased).toBe(true);
 expect(state.rows(spec.delegate).filter(row => ["subject", "neighbor"].includes(String(row.id)))).toEqual(terminal);
 expect(state.calls.slice(start).filter(call => call.delegate === spec.delegate && call.method === "updateMany")).toEqual([]);
 expect(state.rows("domainEvent").filter(row => row.name === "data_subject.erasure_verified")).toHaveLength(2);
});

it("public export and erasure dispatch the same personal catalog model set", async () => {
 const exported = exportDatabase(Object.fromEntries(policies.map(spec => [spec.delegate, [exportRow(spec.model), exportRow(spec.model, true)]])));
 const bundle = (await exportDataSubject(exported.db, input)).bundle;
 expect(Object.keys(bundle.models).sort()).toEqual(EXPORT_POLICIES.map(spec => spec.model).sort());
 for (const rows of Object.values(bundle.models)) expect(rows).toHaveLength(1);
 const erased = database(Object.fromEntries(policies.map(spec => [spec.delegate, [fixture(spec.model).row, fixture(spec.model, true).row]])));
 await eraseDataSubject(erased.db, input);
 const readModels = policies.filter(spec => erased.calls.some(call => call.delegate === spec.delegate && call.method === "findMany"));
 expect(readModels.map(spec => spec.model).sort()).toEqual(Object.keys(bundle.models).sort());
 for (const spec of policies) {
  expect(erased.rows(spec.delegate).find(row => row.id === "subject")).toEqual({ ...fixture(spec.model).row, ...fixture(spec.model).terminal });
  expect(erased.rows(spec.delegate).find(row => row.id === "neighbor")).toEqual(fixture(spec.model, true).row);
 }
 expect(vi.mocked(findUserIdsWithVerifiedEmail)).toHaveBeenCalledWith(email);
});

it.each(["VirtualRegistration", "ScholarshipApplication", "SessionSignup", "MediaRegistration"])("export and erasure cover the same registration-owned rows for %s", async model => {
 const spec = policies.find(policy => policy.model === model)!;
 const name = model === "SessionSignup" ? "name" : "firstName";
 const parents = ["email", "account", "foreign"].map(owner => ({
  ...fixture("Registration", owner === "foreign").row, ...exportRow("Registration", owner === "foreign"), id: owner,
  email: owner === "email" ? email : `${owner}@example.test`, clerkUserId: owner === "account" ? "user_Ada" : null,
 }));
 const rows = ["email", "account", "direct", "foreign"].map(owner => ({
  ...fixture(model, owner === "foreign").row, ...exportRow(model, owner === "foreign"), id: owner,
  email: owner === "direct" ? email : `${owner}-alternate@example.test`, clerkUserId: null,
  registrationId: owner === "direct" ? null : owner, [name]: `Synthetic ${owner}`,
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
