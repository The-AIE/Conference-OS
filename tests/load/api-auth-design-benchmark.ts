/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import bcrypt from "bcryptjs";
import { computeSignature, timingSafeCompare } from "../../src/lib/hmac-signing-secret";

// Standalone synthetic CPU sample, never imported by runtime or the unit suite.
// No validateApiKey, storage, scopes, migration, or production-path proof here.
const token = `cos_${"a".repeat(48)}`;
const collision = `cos_${"a".repeat(8)}${"b".repeat(40)}`;
const fixtureSecret = "public benchmark fixture ".repeat(2);
const payload = (value: string) => `conference-os/api-key/lookup/v1\0${value}`;

function compareSketchDigest(stored: string, computed: string) {
  return /^[0-9a-f]{64}$/.test(stored) && timingSafeCompare(stored, computed);
}

function makeSketch() {
  const digest = computeSignature(payload(token), fixtureSecret);
  const collisionDigest = computeSignature(payload(collision), fixtureSecret);
  const records = new Map([
    [digest, digest],
    // Found candidate with deliberately wrong contents, not a lookup miss.
    [collisionDigest, digest],
  ]);
  return async (presented: string) => {
    const computed = computeSignature(payload(presented), fixtureSecret);
    const candidate = await Promise.resolve(records.get(computed));
    return candidate !== undefined && compareSketchDigest(candidate, computed);
  };
}

async function measure(run: () => Promise<boolean>, count: number) {
  for (let i = 0; i < 3; i++) assert.equal(await run(), true);
  const elapsed: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    const accepted = await run();
    elapsed.push(performance.now() - start);
    assert.equal(accepted, true);
  }
  elapsed.sort((a, b) => a - b);
  return elapsed[Math.floor(count / 2)];
}

async function main() {
  const sketch = makeSketch();
  assert.equal(await sketch(token), true);
  assert.equal(await sketch(collision), false);
  // Wiring checks for this sketch only. Equal malformed inputs ensure the
  // canonical boundary itself rejects them, independent of digest equality.
  for (const malformed of ["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64), "é".repeat(64)]) {
    assert.equal(compareSketchDigest(malformed, malformed), false);
  }
  console.info("Synthetic sketch checks passed; no production authentication coverage.");
  if (process.env.RUN_API_AUTH_DESIGN_BENCHMARK !== "1") return;

  const salt = `$2b$10$${".".repeat(22)}`;
  const matchingHash = await bcrypt.hash(token, salt);
  const wrongHashes: string[] = [];
  for (const suffix of ["b", "c", "d"]) {
    wrongHashes.push(await bcrypt.hash(`cos_${"a".repeat(8)}${suffix.repeat(40)}`, salt));
  }
  const compareCandidates = async (hashes: string[]) => {
    for (const hash of hashes) {
      if (await bcrypt.compare(token, hash)) return true;
    }
    return false;
  };
  const bcryptOneP50Ms = await measure(() => compareCandidates([matchingHash]), 31);
  const bcryptFourP50Ms = await measure(() => compareCandidates([...wrongHashes, matchingHash]), 31);
  const hmacSketchP50Ms = await measure(() => sketch(token), 1001);
  // Aggregate measurements only; no fixture values or subject identifiers.
  console.info(JSON.stringify({
    benchmark: "414-D1-synthetic-cpu", node: process.version, warmups: 3,
    bcryptSamplesPerCase: 31, hmacSamples: 1001,
    bcryptOneP50Ms, bcryptFourP50Ms, hmacSketchP50Ms,
  }));
}

void main().catch(() => {
  // Do not print raw assertion/crypto errors or their fixture arguments.
  console.error("Synthetic benchmark failed.");
  process.exitCode = 1;
});
