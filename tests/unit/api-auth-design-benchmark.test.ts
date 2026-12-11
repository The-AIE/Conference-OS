/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { performance } from "node:perf_hooks";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ findMany: vi.fn(), update: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { apiKey: store } }));

import { validateApiKey } from "@/lib/api-auth";
import { computeSignature, timingSafeCompare } from "@/lib/hmac-signing-secret";

// Public, deterministic synthetic fixtures; never load configuration or a database.
const token = `cos_${"a".repeat(48)}`;
const collision = `cos_${"a".repeat(8)}${"b".repeat(40)}`;
const fixtureSecret = "public benchmark fixture ".repeat(2);
const payload = (value: string) => `conference-os/api-key/lookup/v1\0${value}`;
const runTimedBenchmark = process.env.RUN_API_AUTH_DESIGN_BENCHMARK === "1";

async function measure(run: () => Promise<boolean>, count: number) {
  for (let i = 0; i < 3; i++) expect(await run()).toBe(true);
  const elapsed: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    const accepted = await run();
    elapsed.push(performance.now() - start);
    expect(accepted).toBe(true);
  }
  elapsed.sort((a, b) => a - b);
  return elapsed[Math.floor(count / 2)];
}

async function makeLegacyFixture(includeCollisions = false) {
  const salt = `$2b$10$${".".repeat(22)}`;
  const row = {
    id: "fixture", eventId: null, scopes: ["mcp"], mcpRole: null,
    keyHash: await bcrypt.hash(token, salt),
  };
  const wrongRows = [];
  if (includeCollisions) {
    for (const suffix of ["b", "c", "d"]) {
      wrongRows.push({
        ...row,
        id: `fixture-${suffix}`,
        keyHash: await bcrypt.hash(`cos_${"a".repeat(8)}${suffix.repeat(40)}`, salt),
      });
    }
  }
  const request = new NextRequest("http://localhost/api/mcp", {
    headers: { authorization: `Bearer ${token}` },
  });
  store.update.mockResolvedValue(row);
  const legacy = async () => "keyId" in await validateApiKey(request, "mcp");
  return { legacy, row, wrongRows };
}

function makeProposedFixture() {
  const digest = computeSignature(payload(token), fixtureSecret);
  const collisionLookupDigest = computeSignature(payload(collision), fixtureSecret);
  const records = new Map([
    [digest, { digest }],
    // Force the wrong token through canonical comparison instead of a Map miss.
    [collisionLookupDigest, { digest }],
  ]);
  const proposed = async (presented: string) => {
    const computed = computeSignature(payload(presented), fixtureSecret);
    const candidate = await Promise.resolve(records.get(computed));
    return !!candidate && timingSafeCompare(candidate.digest, computed);
  };
  return { proposed };
}

it("keeps one untimed bcrypt sanity check and compares a found HMAC candidate", async () => {
  const { legacy, row } = await makeLegacyFixture();
  store.findMany.mockResolvedValue([row]);
  expect(await legacy()).toBe(true);

  const { proposed } = makeProposedFixture();
  expect(await proposed(token)).toBe(true);
  // This must fail if the found candidate is accepted without digest comparison.
  expect(await proposed(collision)).toBe(false);
});

it("records local bcrypt authentication and test-only HMAC lookup p50 without timing thresholds", async () => {
  if (!runTimedBenchmark) return;

  const { legacy, row, wrongRows } = await makeLegacyFixture(true);
  store.findMany.mockResolvedValue([row]);
  const bcryptOneP50Ms = await measure(legacy, 31);
  store.findMany.mockResolvedValue([...wrongRows, row]);
  const bcryptFourP50Ms = await measure(legacy, 31);

  // Design sketch only: async in-memory lookup substitutes for unapproved storage.
  // Production imports this file nowhere. It neither migrates nor mints any key.
  const { proposed } = makeProposedFixture();
  expect(await proposed(collision)).toBe(false);
  const hmacP50Ms = await measure(() => proposed(token), 1001);
  // Aggregate measurements only: no tokens, hashes, secrets, or subject identifiers.
  console.info(JSON.stringify({
    benchmark: "414-D1", node: process.version, warmups: 3,
    bcryptSamplesPerCase: 31, hmacSamples: 1001,
    bcryptOneP50Ms, bcryptFourP50Ms, hmacP50Ms,
  }));
}, 120_000);
