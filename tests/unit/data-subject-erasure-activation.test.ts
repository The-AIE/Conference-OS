/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eraseDataSubject, exportDataSubject } from "@/lib/data-subject-rights";
import { RETENTION_CODES, retentionNote, retentionReason } from "@/lib/data-subject-rights/retention";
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

// Full sentences are independently pinned by data-subject-retention.test.ts on main.
it.each(Array.from({ length: 16 }, (_, mask) => mask))("public completion preserves every retained flag combination %s", async mask => {
  const codes = RETENTION_CODES.filter((_, bit) => mask & (1 << bit));
  const reason = retentionReason(codes);
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(codes.includes("UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY") ? ["unsupported-provider-id"] : []);
  const registration = { ...fixture("Registration").row, clerkUserId: codes.includes("UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED") ? "user_Other" : null };
  const copy = { ...fixture("VirtualRegistration", true).row, registrationId: "subject" };
  const phone = { ...fixture("ScholarshipApplication", true).row, registrationId: null, phone: "5551234567" };
  const state = database({ registration: [registration],
    virtualRegistration: codes.includes("COPIED_IDENTITY_ROWS_RETAINED") ? [copy] : [],
    scholarshipApplication: codes.includes("PHONE_ONLY_ROWS_RETAINED") ? [phone] : [],
  });
  const snapshots: { isolation: string; status: unknown }[] = [];
  state.control.afterCommit = isolation => snapshots.push({ isolation, status: state.rows("dataSubjectRequest")[0]?.status });
  const result = await eraseDataSubject(state.db, { ...input, subjectPhone: "5551234567" });
  expect(result).toMatchObject({ status: "COMPLETED", reason });
  expect(state.rows("registration")[0]).toMatchObject(fixture("Registration").terminal);
  expect(state.rows("virtualRegistration")).toEqual(codes.includes("COPIED_IDENTITY_ROWS_RETAINED") ? [copy] : []);
  expect(state.rows("scholarshipApplication")).toEqual(codes.includes("PHONE_ONLY_ROWS_RETAINED") ? [phone] : []);
  expect(state.rows("dataSubjectRequest")[0]).toMatchObject({ status: "COMPLETED", notes: retentionNote(reason, "Erasure completed after catalog verification.") });
  expect(state.rows("auditLog").at(-1)?.diff).toMatchObject({ status: "COMPLETED", ...(reason ? { reason } : {}) });
  expect(state.rows("domainEvent")[0].payload).toMatchObject({ status: "COMPLETED", ...(reason ? { reason } : {}) });
  expect(snapshots).toEqual([
    { isolation: "Serializable", status: "PROCESSING" }, { isolation: "Serializable", status: "PROCESSING" },
    { isolation: "RepeatableRead", status: "PROCESSING" }, { isolation: "Serializable", status: "COMPLETED" },
  ]);
});
