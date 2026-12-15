/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

// Run in the lane's 4 GiB scope. Each variant uses the real PostgreSQL consumer,
// must fail an assertion (not compilation), and restores source even on failure.
const path = "src/lib/payments/dispute-state.ts";
const original = readFileSync(path, "utf8");
const receipt = ".audit/665d1/mutations";
mkdirSync(receipt, { recursive: true });
const mutations = [
  ["history", 'await tx.auditLog.create({ data: auditLogCreateData(historyId, open(dispute.status) ? "invoice.dispute_opened" : "invoice.dispute_closed", capture, observed) });',
    "/* omitted durable history */", "persists missed-open lost closure"],
  ["overlap", 'const clear = current.every(value => won(value.status));', 'const clear = won(next.status);', "keeps overlapping opens"],
  ["lost", 'if (current.some(value => value.status === "lost")) {', 'if (false) {', "persists missed-open lost closure"],
  ["checked-in", 'const safePredecessor = prior?.previousStatus === "CONFIRMED" || prior?.previousStatus === "GROUP_RESERVED";',
    'const safePredecessor = true;', "stores cancelled-seat opens"],
  ["refund", "&& !refunds && !trackedRefunds", "&& !trackedRefunds", "durable won close"],
  ["tracked-refund", "&& !refunds && !trackedRefunds", "&& !refunds", "never restores over later tracked refund evidence"],
  ["provenance", "prior.captureId === prior.stripePaymentId &&", "true &&", "never restores over later legacy dispute evidence"],
  ["replay", "if (delivery) {", "if (false && delivery) {", "persists missed-open lost closure"],
];
function run(name) {
  const result = spawnSync("npx", ["vitest", "run", "--config", "vitest.integration.config.ts",
    "tests/integration/invoice-dispute-history.integration.ts", "--maxWorkers=2"], {
    encoding: "utf8", env: { ...process.env, COS_REQUIRE_POSTGRES: "1" }, timeout: 180_000, maxBuffer: 16 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  writeFileSync(`${receipt}/${name}.log`, output);
  assert.equal(result.error, undefined, `${name}: executor error`);
  assert.equal(result.signal, null, `${name}: interrupted`);
  return { status: result.status, output };
}
try {
  for (const [name, before, after, title] of mutations) {
    assert.equal(original.split(before).length, 2, `${name}: mutation anchor must occur once`);
    writeFileSync(path, original.replace(before, after));
    const result = run(name);
    assert.notEqual(result.status, 0, `${name}: survived`);
    assert.match(result.output, /FAIL\s+tests\/integration\/invoice-dispute-history/);
    assert.ok(result.output.includes(title), `${name}: expected behavioral oracle absent`);
    assert.match(result.output, /AssertionError|Invoice dispute processing failed/);
    console.log(`${name}: killed`);
    writeFileSync(path, original);
  }
} finally {
  writeFileSync(path, original);
}
assert.equal(run("restored").status, 0, "restored source must pass");
console.log(`${mutations.length} mutations killed; restored source passed`);
