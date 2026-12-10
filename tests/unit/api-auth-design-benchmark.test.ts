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
import { computeSignature, verifySignature } from "@/lib/hmac-signing-secret";

// Public, deterministic synthetic fixtures; never load configuration or a database.
const token = `cos_${"a".repeat(48)}`;
const collision = `cos_${"a".repeat(8)}${"b".repeat(40)}`;
const fixtureSecret = "public benchmark fixture ".repeat(2);
const payload = (value: string) => `conference-os/api-key/lookup/v1\0${value}`;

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

it("records local bcrypt authentication and test-only HMAC lookup p50 without timing thresholds", async () => {
  const salt = `$2b$10$${".".repeat(22)}`;
  const row = {
    id: "fixture", eventId: null, scopes: ["mcp"], mcpRole: null,
    keyHash: await bcrypt.hash(token, salt),
  };
  const wrongRows = [];
  for (const suffix of ["b", "c", "d"]) {
    wrongRows.push({
      ...row,
      id: `fixture-${suffix}`,
      keyHash: await bcrypt.hash(`cos_${"a".repeat(8)}${suffix.repeat(40)}`, salt),
    });
  }
  const request = new NextRequest("http://localhost/api/mcp", {
    headers: { authorization: `Bearer ${token}` },
  });
  store.update.mockResolvedValue(row);
  const legacy = async () => "keyId" in await validateApiKey(request, "mcp");
  store.findMany.mockResolvedValue([row]);
  const bcryptOneP50Ms = await measure(legacy, 31);
  store.findMany.mockResolvedValue([...wrongRows, row]);
  const bcryptFourP50Ms = await measure(legacy, 31);

  // Design sketch only: async in-memory lookup substitutes for unapproved storage.
  // Production imports this file nowhere. It neither migrates nor mints any key.
  const digest = computeSignature(payload(token), fixtureSecret);
  const records = new Map([[digest, { digest }]]);
  const proposed = async (presented: string) => {
    const candidate = await Promise.resolve(records.get(computeSignature(payload(presented), fixtureSecret)));
    return !!candidate && verifySignature({
      payload: payload(presented), signature: candidate.digest, secret: fixtureSecret,
    });
  };
  expect(await proposed(collision)).toBe(false);
  expect(verifySignature({ payload: payload(token), signature: digest, secret: "" })).toBe(false);
  const hmacP50Ms = await measure(() => proposed(token), 1001);
  // Aggregate measurements only: no tokens, hashes, secrets, or subject identifiers.
  console.info(JSON.stringify({
    benchmark: "414-D1", node: process.version, warmups: 3,
    bcryptSamplesPerCase: 31, hmacSamples: 1001,
    bcryptOneP50Ms, bcryptFourP50Ms, hmacP50Ms,
  }));
}, 120_000);
