/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { exportDataSubject } from "@/lib/data-subject-rights/export";
import { EXPORT_POLICIES, validateExportPolicy } from "@/lib/data-subject-rights/export-fields";
import * as projection from "@/lib/data-subject-rights/export-projection";
import * as adapters from "@/lib/data-subject-rights/erasure-adapters";
import * as collector from "@/lib/data-subject-rights/export-read";
import { discoverErasure } from "@/lib/data-subject-rights/erasure-discovery";
import { executeErasurePass } from "@/lib/data-subject-rights/erasure-pass";
import { subjectCoverageContext } from "@/lib/data-subject-rights/coverage";
import { accountErasureKey, subjectLedgerKey } from "@/lib/data-subject-rights/alias";
import { database, fixture, policies, email, foreign } from "./erasure-pass-fixture";
import { exportDatabase, exportRow } from "../helpers/data-subject-export-db";
vi.mock("@/lib/identity/provider", () => ({ findUserIdsWithVerifiedEmail: async () => ["user_Ada"] }));
beforeEach(() => vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "71".repeat(32)));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const personal = policies.filter(p => p.ownership === "owned");
const subject = subjectCoverageContext({ subjectEmail: email, clerkIds: ["user_Ada"] });
const forbidden = [foreign, "Bob", "Brown", "ForeignBillingContact", "user_Bob", "2025550198", "+45 20.25.55.01", "2025-55-01 98", "never-export"];
function seed(foreignOwner = false) {
  return Object.fromEntries(policies.map(spec => [spec.delegate, [false, true].map(neighbour => {
    const row = { ...fixture(spec.model, neighbour).row, ...exportRow(spec.model, neighbour) };
    if (!neighbour) for (const [field, treatment] of Object.entries(EXPORT_POLICIES.find(p => p.model === spec.model)?.fields ?? {})) {
      if (typeof treatment !== "object" || !("authored" in treatment) || treatment.authored !== "other" && !(foreignOwner && treatment.ownerEmailField)) continue;
      if (foreignOwner && treatment.ownerEmailField) row[treatment.ownerEmailField] = foreign;
      row[field] = treatment.kind === "strings" ? forbidden : /^(json|answer)/.test(treatment.kind)
        ? Object.fromEntries(forbidden.map(value => [value, { [value]: value }])) : forbidden.join(" ");
    }
    return row;
  })]));
}
async function exported(foreignOwner = false) {
  const state = exportDatabase(seed(foreignOwner));
  const before = policies.map(p => structuredClone(state.rows(p.delegate)));
  const result = await exportDataSubject(state.db, { subjectEmail: email, requestedByClerkId: "user_operator" });
  for (const [i, spec] of policies.entries()) {
    const rows = state.rows(spec.delegate).filter(r => before[i].some(old => old.id === r.id));
    expect(rows, spec.model).toEqual(before[i]);
  }
  return result;
}
function assertArtifact(result: Awaited<ReturnType<typeof exported>>) {
  expect(Object.keys(result.bundle.models).sort()).toEqual(personal.map(p => p.model).sort());
  for (const policy of EXPORT_POLICIES) {
    expect(result.bundle.models[policy.model], policy.model).toHaveLength(1);
    expect(Object.keys(result.bundle.models[policy.model][0]).sort(), policy.model).toEqual([...policy.exportFields].sort());
  }
  for (const bytes of [result.json, result.csv, JSON.stringify(result.bundle)]) {
    for (const value of forbidden) expect(bytes).not.toContain(value);
  }
  expect(JSON.parse(result.json)).toEqual(result.bundle);
  expect(result.bundle.volunteerWaiverAcceptances).toEqual([]);
}
it("projects all catalog models without foreign rows, strict-field identifiers or source writes", async () => {
  assertArtifact(await exported());
});
it("withholds foreign owner-side fields on included rows across the catalog", async () => {
  const result = await exported(true);
  assertArtifact(result);
  const ownerFields = EXPORT_POLICIES.flatMap(policy => Object.entries(policy.fields).flatMap(([field, treatment]) =>
    typeof treatment === "object" && "ownerEmailField" in treatment && treatment.ownerEmailField
      ? [{ model: policy.model, field, owner: treatment.ownerEmailField }] : []));
  expect(ownerFields.length).toBeGreaterThan(0);
  for (const { model, field, owner } of ownerFields) {
    expect(result.bundle.models[model][0][owner], `${model}.${owner}`).toBe("[redacted]");
    expect(result.bundle.models[model][0][field], `${model}.${field}`).toBe("[redacted]");
  }
});
it("detects a projection that trusts a mismatched owner email", async () => {
  const original = projection.projectExportRow;
  vi.spyOn(projection, "projectExportRow").mockImplementation((model, row, ...rest) => {
    const unsafe = { ...row };
    for (const treatment of Object.values(EXPORT_POLICIES.find(p => p.model === model)!.fields)) {
      if (typeof treatment === "object" && "ownerEmailField" in treatment && treatment.ownerEmailField) unsafe[treatment.ownerEmailField] = email;
    }
    return original(model, unsafe, ...rest);
  });
  await expect(exported(true).then(assertArtifact)).rejects.toThrow();
});
it("exposes the declared identity-field exception to universal foreign-identifier exclusion", async () => {
  const state = exportDatabase({ volunteerProfile: [{ ...exportRow("VolunteerProfile"), name: forbidden.join(" ") }] });
  const result = await exportDataSubject(state.db, { subjectEmail: email, requestedByClerkId: "user_operator" });
  expect(result.bundle.models.VolunteerProfile[0].name).toBe(forbidden.join(" "));
  expect(result.bundle.knownLimits.notes[0]).toContain("Such content may include third-party details.");
});
it.each(personal.map(p => p.model))("witnesses both export dispatch and erasure handling for %s", async model => {
  const result = await exported();
  expect(result.bundle.models[model]).toHaveLength(1);
  const claim = { id: "request", subjectEmail: subjectLedgerKey(email), activeErasureKey: accountErasureKey("user_Ada") };
  // The erasure oracle is independent of the exporter and includes retained-column handlers.
  const state = database(Object.fromEntries(policies.map(p => [p.delegate, [fixture(p.model).row, fixture(p.model, true).row]])));
  state.rows("dataSubjectRequest").push({ ...claim, type: "ERASURE", status: "PROCESSING", updatedAt: new Date(), requestedByClerkId: "user_operator" });
  const observed = await discoverErasure(state.db, subject);
  const pass = await executeErasurePass(state.db, observed, claim);
  const spec = personal.find(p => p.model === model)!;
  expect(pass.retained.filter(r => r.model === model).map(r => r.id)).toEqual(["subject"]);
  expect(state.rows(spec.delegate)[0]).toEqual({ ...fixture(model).row, ...fixture(model).terminal });
  expect(state.rows(spec.delegate)[1]).toEqual(fixture(model, true).row);
});
it.each(["omit", "raw", "missing-field"])("detects a real exporter %s mutation", async attack => {
  const original = projection.projectExportRow;
  vi.spyOn(projection, "projectExportRow").mockImplementation((...args) => {
    const row = original(...args);
    if (args[0] !== "BugReport") return row;
    if (attack === "raw") return args[1];
    if (attack === "omit") return {};
    delete row.pageContext; return row;
  });
  await expect(exported().then(assertArtifact)).rejects.toThrow();
});
it("detects an erasure adapter that is listed but never writes", async () => {
  const state = database({ newsletterSubscriber: [fixture("NewsletterSubscriber").row] });
  const claim = { id: "request", subjectEmail: subjectLedgerKey(email), activeErasureKey: accountErasureKey("user_Ada") };
  state.rows("dataSubjectRequest").push({ ...claim, type: "ERASURE", status: "PROCESSING", updatedAt: new Date(), requestedByClerkId: "user_operator" });
  const before = structuredClone(state.rows("newsletterSubscriber"));
  // Report a nonempty terminal projection without performing the corresponding write.
  const adapter = vi.spyOn(adapters, "applyErasureDelta").mockResolvedValue({ email: "erased@example.test" });
  const pass = await executeErasurePass(state.db, await discoverErasure(state.db, subject), claim);
  expect(adapter).toHaveBeenCalledWith(expect.anything(), "NewsletterSubscriber", expect.objectContaining({ id: "subject" }), expect.objectContaining({ email: expect.any(String) }));
  expect(pass.rowsUpdated).toBe(1);
  expect(pass.retained[0].projection.email).toBe("erased@example.test");
  expect(state.calls.filter(c => c.delegate === "newsletterSubscriber" && ["update", "updateMany"].includes(c.method))).toEqual([]);
  expect(state.rows("newsletterSubscriber")).toEqual(before);
  expect(() => expect(state.rows("newsletterSubscriber")[0]).toEqual({ ...fixture("NewsletterSubscriber").row, ...fixture("NewsletterSubscriber").terminal })).toThrow();
});
it("rejects a collector iteration that silently omits a populated model", async () => {
  const original = collector.collectSubjectExport;
  vi.spyOn(collector, "collectSubjectExport").mockImplementation(async (...args) => {
    const result = await original(...args);
    result.rowCount -= result.models.UserBadge.length;
    delete result.models.UserBadge;
    return result;
  });
  await expect(exported()).rejects.toThrow(/^EXPORT_FAILED$/);
});
it.each(personal.map(p => p.model))("rejects missing fields or changed delegate policy for %s", model => {
  const policy = EXPORT_POLICIES.find(p => p.model === model)!;
  expect(() => validateExportPolicy({ ...policy, delegate: "unlisted" })).toThrow("EXPORT_PROJECTION_INVALID");
  expect(() => validateExportPolicy({ ...policy, exportFields: policy.exportFields.slice(1) })).toThrow("EXPORT_PROJECTION_INVALID");
});
it.each(["Event", "Organization", "QueueRoutingRule", "VolunteerWaiverAcceptance", "Unlisted"])("rejects a whole-row policy for %s", model => {
  expect(() => validateExportPolicy({ ...EXPORT_POLICIES[0], model })).toThrow("EXPORT_PROJECTION_INVALID");
});
function writerModels(text: string) {
  const source = ts.createSourceFile("adapters.ts", text, ts.ScriptTarget.Latest, true);
  const fn = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "applyErasureDelta");
  const models: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression)) models.push(node.expression.text);
    ts.forEachChild(node, visit);
  }
  if (!fn) throw new Error("Missing actual erasure dispatcher");
  visit(fn);
  expect(models.sort()).toEqual(personal.filter(p => Object.keys(p.redact).length).map(p => p.model).sort());
}
it("compares concrete erasure routes with the catalog and rejects removed or extra handlers", () => {
  const source = readFileSync("src/lib/data-subject-rights/erasure-adapters.ts", "utf8");
  writerModels(source);
  const line = source.split("\n").find(l => l.includes('case "Registration": result'))!;
  expect(() => writerModels(source.replace(line, ""))).toThrow();
  for (const model of ["Event", "VolunteerWaiverAcceptance", "Unknown"]) {
    expect(() => writerModels(source.replace(line, `${line}\n${line.replace('"Registration"', JSON.stringify(model))}`))).toThrow();
  }
});
