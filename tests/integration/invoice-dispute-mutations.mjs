/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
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

// Each mutant runs ONLY its named case. The strict integration reporter also rejects
// filtered-out tests; its exit code alone is never accepted as mutation proof.
function main() {
  const path = "src/lib/payments/dispute-state.ts";
  const test = "tests/integration/invoice-dispute-history.integration.ts";
  const refundPath = "src/lib/payments/invoice-refund-store.ts";
  const refundTest = "tests/integration/invoice-refund-replay.integration.ts";
  const receipt = ".audit/665-dispute-mutations";
  mkdirSync(receipt, { recursive: true });
  const thaw = 'if (clear && seat.status === "DISPUTED") target = "CONFIRMED";';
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
    ["lost", path, 'if (current.some(value => value.status === "lost")) {', 'if (false) {', test,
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
  function run(name, file, title) {
    const jsonPath = `${receipt}/${name}.json`;
    rmSync(jsonPath, { force: true });
    const pattern = title?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const result = spawnSync("npx", ["vitest", "run", "--config", "vitest.integration.config.ts", file,
      "--maxWorkers=2", "--reporter=json", `--outputFile=${jsonPath}`, ...(pattern ? ["-t", ` ${pattern}$`] : [])], {
      encoding: "utf8", env: { ...process.env, COS_REQUIRE_POSTGRES: "1" }, timeout: 180_000, maxBuffer: 16 * 1024 * 1024,
    });
    writeFileSync(`${receipt}/${name}.log`, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
    assert.equal(result.error, undefined, `${name}: executor error`);
    assert.equal(result.signal, null, `${name}: interrupted`);
    return { status: result.status, report: JSON.parse(readFileSync(jsonPath, "utf8")) };
  }
  for (const [name, source, before, after, file, title] of mutations) {
    const original = readFileSync(source, "utf8");
    assert.equal(original.split(before).length, 2, `${name}: mutation anchor must occur once`);
    try {
      writeFileSync(source, original.replace(before, after));
      assertNamedMutationKilled(run(name, file, title), file, title);
      console.log(`${name}: exact case killed`);
    } finally {
      writeFileSync(source, original);
    }
  }
  for (const [name, file] of [["restored-disputes", test], ["restored-refunds", refundTest]]) {
    const result = run(name, file);
    assert.equal(result.status, 0, `${name}: full restored source must pass`);
    const cases = result.report.testResults.flatMap(suite => suite.assertionResults);
    assert.ok(cases.length > 0 && cases.every(row => row.status === "passed"), `${name}: no skipped or failed cases`);
  }
  console.log(`${mutations.length} exact-case mutations killed; both full restored suites passed`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
