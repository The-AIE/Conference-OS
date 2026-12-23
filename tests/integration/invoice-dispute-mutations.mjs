/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, rmSync, mkdtempSync, cpSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

/** Logs and another case's failure cannot substitute for the selected case's result. */
export function assertNamedMutationKilled(result, file, title) {
  assert.equal(result.status, 1, "mutant must fail normally");
  assert.equal(result.report.testResults.length, 1, "exactly one suite must run");
  const suite = result.report.testResults[0];
  assert.ok(suite.name.endsWith(`/${file}`), "wrong suite");
  const selected = suite.assertionResults.filter(row => row.title === title);
  assert.equal(selected.length, 1, "exactly one named case must be collected");
  assert.equal(selected[0].status, "failed", "named case survived");
  assert.match(selected[0].failureMessages.join("\n"), /AssertionError|Invoice dispute processing failed|Error: promise resolved [^\n]* instead of rejecting/, "not a behavioral failure");
  assert.equal(suite.assertionResults.filter(row => ["passed", "failed"].includes(row.status)).length, 1,
    "another case executed");
}

/** Source files are copied, never linked. Even SIGKILL can only strand disposable files. */
export function createMutationCopy(root, files) {
  const directory = mkdtempSync(join(tmpdir(), "cos-dispute-mutants-"));
  try {
    for (const file of files) {
      assert.ok(file && !relative(root, resolve(root, file)).startsWith("..") && !file.startsWith("/"));
      const target = join(directory, file);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(join(root, file), target, { dereference: true });
    }
    return { directory, dispose: () => rmSync(directory, { recursive: true, force: true }) };
  } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
}

/** This Git-dependent nested Vitest proof runs only in the required hosted entrypoint. */
function runHostedInventoryProof() {
  const reference = spawnSync("git", ["rev-parse", "--verify", "refs/remotes/origin/main"], { encoding: "utf8", timeout: 10_000 });
  if (reference.status !== 0) {
    const fetch = spawnSync("git", ["fetch", "--no-tags", "--depth=1", "origin", "main:refs/remotes/origin/main"], { encoding: "utf8", timeout: 60_000 });
    assert.equal(fetch.status, 0, "hosted proof requires origin/main; bounded fetch failed");
  }
  const proof = spawnSync(process.execPath, ["--test", "tests/hosted/fictional-inventory-import.test.mjs"], { encoding: "utf8", timeout: 300_000 });
  assert.equal(proof.status, 0, proof.stdout + proof.stderr);
  console.log("hosted fictional inventory proof passed");
}

// Each mutant runs ONLY its named case. The strict integration reporter also rejects
// filtered-out tests; its exit code alone is never accepted as mutation proof.
function main() {
  runHostedInventoryProof();
  const path = "src/lib/payments/dispute-state.ts";
  const test = "tests/integration/invoice-dispute-history.integration.ts";
  const refundPath = "src/lib/payments/invoice-refund-store.ts";
  const refundTest = "tests/integration/invoice-refund-replay.integration.ts";
  const receipt = resolve(".audit/665-dispute-mutations");
  const listed = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { encoding: "utf8" });
  assert.equal(listed.status, 0);
  const copy = createMutationCopy(process.cwd(), listed.stdout.split("\0").filter(Boolean));
  cpSync(resolve("src/generated"), join(copy.directory, "src/generated"), { recursive: true, dereference: true });
  symlinkSync(resolve("node_modules"), join(copy.directory, "node_modules"), "dir");
  try {
  mkdirSync(receipt, { recursive: true });
  const thaw = 'if (clear && seat.status === "DISPUTED") { target = "CONFIRMED"; await tx.registration.update({ where: { id: seat.id }, data: { status: target } }); }';
  const anchor = '// Clean Charge snapshots and absent local refund rows cannot authorize a thaw.';
  const mutations = [
    ["history", path, 'await tx.auditLog.create({ data: auditLogCreateData(historyId, historyAction, capture, observed) });',
      '/* omitted durable history */', test, 'persists missed-open lost closure for CONFIRMED and denies access'],
    ["event-history", path, 'auditLogCreateData(historyId, historyAction, capture, observed)',
      'auditLogCreateData(historyId, "invoice.dispute_closed", capture, observed)', test,
      'records a delayed created delivery as opened while canonical won never reopens inventory'],
    ["ownership", path, 'stripeObjectId(payment.invoice, "in") !== capture.invoiceId ||', '', test,
      'rejects canonical invoice payment invoice mismatch'],
    ["overlap", path, 'const clear = current.every(value => won(value.status));', 'const clear = won(next.status);', test,
      'keeps overlapping opens and closes in either order (reverse=false)'],
    ["lost", path, 'if (lostTransition) {', 'if (false) {', test,
      'persists missed-open lost closure for CONFIRMED and denies access'],
    ["checked-in", path, anchor, thaw, test, 'stores cancelled-seat opens and won closes without restoring cancelled or checked-in predecessors'],
    ["refund", path, anchor, thaw, test, 'never thaws an unrecorded successful refund with selected-after ordering'],
    ["sibling-refund", path, anchor, thaw, test, 'never thaws an unrecorded successful refund with sibling-after ordering'],
    ["tracked-refund", path, anchor, thaw, test, 'never restores over later tracked refund evidence'],
    ["provenance", path, anchor, thaw, test, 'never restores over later legacy dispute evidence'],
    ["blocked-set", path, 'registrationIds: blocked.map(row => row.id)', 'registrationIds: seats.map(row => row.id)', test,
      'lists exactly the blocked organizer-cancelled seat while its sibling is restored'],
    ["du-id", "src/lib/payments/stripe-object-id.ts", 'stripeObjectId(value, "du") ?? stripeObjectId(value, "dp")',
      'stripeObjectId(value, "dp")', test, 'persists and replays du dispute IDs through the real store'],
    ...["appeal_needs_response", "appeal_under_review", "prevented"].map(status => [status, path,
      `${status}: "${status === "prevented" ? "review" : "freeze"}"`, `${status}: "won"`, test,
      `records ${status} as access-blocking canonical state with exact replay`]),
    ["replay", path, 'if (delivery) {', 'if (false && delivery) {', test,
      'persists missed-open lost closure for CONFIRMED and denies access'],
    ["takeover", refundPath, 'if (exact && !sameCapture(refundStateSchema.parse(exact.diff), capture)) throw invalid();',
      '/* omitted ownership guard */', refundTest, 'rejects refund takeover even when both refunds fit the sibling capture'],
  ];
  const capturePath = "src/lib/payments/invoice-capture-evidence.ts";
  const parityTest = "tests/unit/invoice-capture-parity.test.ts";
  for (const consumer of ["refund", "dispute"]) for (const [mode, before, after] of [
    ["row id", 'row.id !== captureId(value.paymentId) || ', ''],
    ["entity type", 'row.entityType !== "StripeCapture" || ', ''],
    ["entity id", 'row.entityId !== value.paymentId', 'false'],
    ["action", 'row.action !== "invoice.capture" ||', ''],
    ["distinct charge", 'new Set(captures.map(value => value.chargeId)).size !== captures.length ||', ''],
    ["count", 'captures.length > 20 || ', ''],
    ["sum", 'captures.reduce((sum, value) => sum + value.amountCents, 0) !== invoice.amountCents', 'false'],
    ["amount", 'amountCents: z.number().int().nonnegative().safe()', 'amountCents: z.number().int().safe()'],
    ["currency", 'value.currency !== capture.currency', 'false'],
    ...["orderId", "eventId", "ticketInvoiceId", "invoiceId"].map(key => [key, `value.${key} !== capture.${key} ||`, '']),
    ["order amount", 'invoice.amountCents !== invoice.ticketOrder.amountCents', 'false'],
    ["order currency", 'invoice.ticketOrder.currency !== capture.currency || ', ''],
  ]) mutations.push([`${consumer}-${mode.replaceAll(" ", "-")}`, capturePath, before, after, parityTest,
    `rejects ${mode} in ${consumer} capture inventory`]);
  mutations.push(
    ["later-lost-exact", path, 'if (lostTransition) {', 'if (false) {', test,
      'commits later lost close with exact evidence under the shared lock and replays once'],
    ...["amount", "currency"].map(kind => [`later-lost-${kind}-drift`, path,
      'const drift = previous &&', 'const drift = false && previous &&', test,
      `commits later lost close with ${kind} drift evidence under the shared lock and replays once`]),
    ["later-lost-review", path, 'if (drift) {', 'if (false) {', test,
      'commits later lost close with amount drift evidence under the shared lock and replays once'],
    ["initial-currency", path, 'if (!previous && dispute.currency !== capture.currency) throw invalid();', '', test,
      'rejects initial currency mismatch without trusting a lost close or writing history'],
    ["later-lost-lock", path, 'await lockInvoiceFunding(tx, capture.invoiceId);', 'await lockInvoiceFunding(tx, capture.paymentId);', test,
      'commits later lost close with currency drift evidence under the shared lock and replays once'],
    ["terminal-won", path, 'previous.status === "lost" || won(previous.status) || drift', 'previous.status === "lost" || drift', test,
      'preserves won when an earlier concurrent appeal snapshot commits later'],
    ["larger-amount", path, 'dispute.currency !== capture.currency', 'dispute.currency !== capture.currency || dispute.amount > capture.amountCents', test,
      'records a larger provider dispute without treating amount as ownership'],
    ["legacy-group", path, '? "legacy" as const', '? "capture" as const', test,
      'routes receipt-less legacy group GROUP_RESERVED through the service with exact effects'],
    ["legacy-store", path, 'legacy.length > 0 && legacy.length <= 500', 'legacy.length > 0 && legacy.length <= 500 && legacy.every(row => !row.ticketOrderId)', test,
      'routes receipt-less legacy group GROUP_RESERVED through the service with exact effects'],
    ["unknown-review", path, 'const id = `invoice-dispute-unmapped:${identity.id}`;', 'throw invalid(); const id = `invoice-dispute-unmapped:${identity.id}`;', test,
      'acknowledges unknown ownership with bounded durable review and exact replay'],
    ["raw-query", path, 'const clear = current.every(value => won(value.status));', 'const clear = current.every(value => won(value.status)); await tx.$queryRaw`SELECT 1`;', test,
      'bounds history reads and provider calls for 50 seats and replay'],
    ["per-seat", path, 'await tx.registration.updateMany({ where: { id: { in: transitions.map(row => row.registrationId) } }, data: { status: target } });',
      'for (const row of transitions) await tx.registration.updateMany({ where: { id: row.registrationId }, data: { status: target } });', test,
      'bounds history reads and provider calls for 50 seats and replay'],
    ["shared-lock", refundPath, 'await lockInvoiceFunding(tx, capture.invoiceId);', 'await lockInvoiceFunding(tx, capture.paymentId);', test,
      'serializes settlement refund and dispute on the same invoice lock'],
  );
  for (const caller of ["classify", "apply"]) for (const [mode, before, after] of [
    ["row id", 'row.id !== captureId(value.paymentId) || ', ''],
    ["entity type", 'row.entityType !== "StripeCapture" || ', ''],
    ["entity id", 'row.entityId !== value.paymentId', 'false'],
    ["action", 'row.action !== "invoice.capture" ||', ''],
    ["schema", 'amountCents: z.number().int().nonnegative().safe()', 'amountCents: z.number().int().safe()'],
  ]) mutations.push([`${caller}-receipt-${mode.replaceAll(" ", "-")}`, capturePath, before, after, parityTest,
    `rejects ${mode} at the ${caller} receipt boundary`]);
  mutations.push(
    ["group-only-audit", path, 'const audited = [...transitions, ...groupOnly];', 'const audited = [...transitions];', test,
      'audits every actual group cancellation with 0 changed seats'],
    ["aggregate-group", path, 'const cancelled = lostTransition ?', 'const cancelled = current.some(value => value.status === "lost") ?', test,
      'does not inherit another dispute loss for group effects reverse=false'],
    ["audit-count", path, 'transitions, audits };', 'transitions, audits: 1 };', test,
      'audits every actual group cancellation with 2 changed seats'],
    ["unknown-dedup", path, 'const id = `invoice-dispute-unmapped:${identity.id}`;', 'const id = `invoice-dispute-unmapped:${eventId}`;', test,
      'deduplicates unknown created closed and replay observations against the real dispute'],
    ["locked-membership", capturePath, ' && value.capturedAt === capture.capturedAt', '', parityTest,
      'revalidates exact local receipt membership after the shared funding lock'],
    ["committed-replay", path, 'const delivery = known === undefined ? await client.auditLog.findUnique({ where: { id: historyId } }) : known;', 'const delivery = null;', test,
      'acknowledges committed delivery before mutable inventory funding checks'],
  );
  mutations.push(
    ["legacy-charge-pi", "src/lib/payments/payment-lifecycle.ts", 'payment_intent: paymentId',
      'payment_intent: null', "tests/unit/invoice-dispute-routing.test.ts",
      'passes validated legacy PaymentIntent snapshot for missing dispute identity'],
    ["invoice-shape", "src/lib/payments/dispute-charge.ts", 'if (charge?.invoice != null && !invoiceId) throw invalid();', '', test,
      'validates exact replay invoice malformed in service and webhook'],
    ["charges-api", path, 'return review(tx, id, identity.id, chargeId, paymentId, "dispute_ownership_unknown", !!claims?.some(row => row.id === id));',
      'return null;', test, 'records concurrent Charges API unknown ownership immutably through service and webhook'],
    ["immutable-review", path, 'where: { id }, update: {}, create: data', 'where: { id }, update: { diff: data.diff }, create: data', test,
      'records concurrent Charges API unknown ownership immutably through service and webhook'],
    ["permanent-funding", path, 'won(dispute.status) && legacyRestorationEvidence(chargeInput, dispute.currency)', 'false', test,
      'checks legacy won funding before restoration for partially refunded'],
    ["shared-identity", "src/lib/payments/dispute-charge.ts", 'paymentId: chargePayment ?? disputePayment', 'paymentId: chargePayment', test,
      'normalizes capture identity for dispute only'],
    ["shared-legacy-identity", "src/lib/payments/dispute-charge.ts", 'paymentId: chargePayment ?? disputePayment', 'paymentId: chargePayment', test,
      'normalizes legacy identity for dispute only'],
    ["typed-category", "src/lib/payments/dispute-failure.ts", 'if (error instanceof DisputeProblem) return error.category;',
      'if (error instanceof Error && error.message === "Invoice capture ownership invalid") return "ownership_evidence";',
      "tests/unit/dispute-problem-source.test.ts", 'preserves typed ownership categories from throwing helpers after wording changes'],
    ["legacy-invoice", path, 'await assertInvoiceOwnership(client, paymentId, invoiceId, capture);', '', test,
      'validates every supplied invoice before legacy effects or acknowledgement'],
    ["unknown-invoice", path, 'await assertInvoiceOwnership(client, paymentId, invoiceId, capture);', '', test,
      'validates every supplied invoice before unknown effects or acknowledgement'],
    ["cross-order-invoice", path, 'if (mismatch) throw invalid();', '', test,
      'rejects cross-order invoice disagreement for legacy without effects'],
    ["replay-invoice", path, 'async function replay(client: OwnershipClient, known?: AuditLog | null) {',
      'async function replay(client: OwnershipClient, known?: AuditLog | null) { const invoiceId = null;', test,
      'validates exact replay invoice foreign in service and webhook'],
    ["won-sibling-freeze", path, 'won(next.status) && siblingOpen', 'false', test,
      'freezes repaired seats on a sibling won close while another dispute stays open'],
    ["reused-canonical-lost", path,
      'const lostTransition = dispute.status === "lost" && next.disputeId === dispute.id && !won(next.status);',
      'const lostTransition = next.status === "lost" && next.disputeId === dispute.id;', test,
      'does not reuse a canonical lost close to cancel repaired seats on a later won or open delivery'],
    ["terminal-won-lost", path,
      'const lostTransition = dispute.status === "lost" && next.disputeId === dispute.id && !won(next.status);',
      'const lostTransition = dispute.status === "lost" && next.disputeId === dispute.id;', test,
      'keeps confirmed seats and records dispute_terminal_reopen when a later lost delivery follows canonical won'],
    ["sticky-lost-sibling-freeze", path,
      '(!clear && !won(next.status) && (next.status !== "lost" || siblingOpen)) || (won(next.status) && siblingOpen)',
      '(!clear && !won(next.status) && next.status !== "lost") || (won(next.status) && siblingOpen)', test,
      'freezes repaired seats when a won or open delivery follows a canonical loss while a sibling stays open'],
  );
  function run(name, file, title) {
    const jsonPath = `${receipt}/${name}.json`;
    rmSync(jsonPath, { force: true });
    const pattern = title?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const result = spawnSync("npx", ["vitest", "run", "--config", file.startsWith("tests/unit/") ? "vitest.config.ts" : "vitest.integration.config.ts", file,
      "--maxWorkers=2", "--reporter=json", `--outputFile=${jsonPath}`, ...(pattern ? ["-t", `(?:^| )${pattern}$`] : [])], {
      cwd: copy.directory, encoding: "utf8", env: { ...process.env, COS_REQUIRE_POSTGRES: "1" }, timeout: 180_000, maxBuffer: 16 * 1024 * 1024,
    });
    writeFileSync(`${receipt}/${name}.log`, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
    assert.equal(result.error, undefined, `${name}: executor error`);
    assert.equal(result.signal, null, `${name}: interrupted`);
    return { status: result.status, report: JSON.parse(readFileSync(jsonPath, "utf8")) };
  }
  for (const [name, source, before, after, file, title] of mutations) {
    const isolatedSource = join(copy.directory, source);
    const original = readFileSync(isolatedSource, "utf8");
    assert.equal(original.split(before).length, 2, `${name}: mutation anchor must occur once`);
    try {
      writeFileSync(isolatedSource, original.replace(before, after));
      assertNamedMutationKilled(run(name, file, title), file, title);
      console.log(`${name}: exact case killed`);
    } finally {
      writeFileSync(isolatedSource, original);
    }
  }
  for (const [name, file] of [["restored-disputes", test], ["restored-refunds", refundTest], ["restored-parity", parityTest]]) {
    const result = run(name, file);
    assert.equal(result.status, 0, `${name}: full restored source must pass`);
    const cases = result.report.testResults.flatMap(suite => suite.assertionResults);
    assert.ok(cases.length > 0 && cases.every(row => row.status === "passed"), `${name}: no skipped or failed cases`);
  }
  console.log(`${mutations.length} exact-case mutations killed; all full restored suites passed`);
  } finally { copy.dispose(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
