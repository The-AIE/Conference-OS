/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { initializePartnerDiscountCodeInTransaction } from "@/lib/partner-discount-code-server";

// The approval owns the only transaction. A nested/global client operation
// must fail even if a test's transaction-local row is otherwise valid.
vi.mock("@/lib/db", () => ({
  prisma: new Proxy({}, {
    get() { throw new Error("approval tried to use the root client"); },
  }),
}));

type Row = {
  id: string;
  eventId: string;
  notes: string | null;
  customBenefits: Record<string, unknown>;
  publishCodeOnPartnerPage: boolean;
  tier: { name: string; price: number; kind: string; eventId: string | null };
};

function fixture(existing: string | null = null, publish = false) {
  const before: Row = {
    id: "partner-1",
    eventId: "event-1",
    notes: null,
    customBenefits: {
      compTicketAllotment: 4,
      ...(existing ? { partnerDiscountCodeId: existing } : {}),
      ...(existing && publish ? { publishedPartnerDiscountCodeId: existing } : {}),
    },
    publishCodeOnPartnerPage: publish,
    tier: { name: "Community Partner", price: 0, kind: "LEVEL", eventId: "event-1" },
  };
  let committed = structuredClone(before);
  let queryCount = 0;
  let writes = 0;
  const codes = [
    { id: "code-1", eventId: "event-1", isScholarship: false },
    { id: "code-2", eventId: "event-1", isScholarship: false },
    { id: "elsewhere", eventId: "event-2", isScholarship: false },
    { id: "scholarship", eventId: "event-1", isScholarship: true },
  ];
  const peers: Row[] = [];

  async function approve(
    code: string | null,
    { eventId = "event-1", failAfter = false, failBenefitsWrite = false }:
      { eventId?: string; failAfter?: boolean; failBenefitsWrite?: boolean } = {},
  ) {
    // Simulates the caller's transaction snapshot, commit and rollback;
    // native Serializable conflict handling is verified separately.
    const local = structuredClone(committed);
    const tx = {
      eventSponsor: {
        findFirst: async ({ where }: { where: { id: string | { not: string }; eventId: string; customBenefits?: { path: string[]; equals: string } } }) => {
          queryCount++;
          if (typeof where.id === "string") {
            return local.id === where.id && local.eventId === where.eventId ? structuredClone(local) : null;
          }
          const otherId = where.id.not;
          const key = where.customBenefits?.path[0];
          return peers.find((p) => p.eventId === where.eventId && p.id !== otherId &&
            key && p.customBenefits[key] === where.customBenefits?.equals) ?? null;
        },
        update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
          assert.equal(where.id, local.id);
          writes++;
          if (failBenefitsWrite && "customBenefits" in data) throw new Error("benefits write failed");
          Object.assign(local, structuredClone(data));
          return local;
        },
      },
      discountCode: {
        findFirst: async ({ where }: { where: { id: string; eventId: string; isScholarship: boolean } }) => {
          queryCount++;
          return codes.find((c) => c.id === where.id && c.eventId === where.eventId &&
            c.isScholarship === where.isScholarship) ?? null;
        },
      },
    } as unknown as Prisma.TransactionClient;
    await initializePartnerDiscountCodeInTransaction(tx, eventId, local.id, code);
    if (failAfter) throw new Error("later approval step failed");
    committed = local;
  }

  return {
    before,
    approve,
    peers,
    row: () => committed,
    counts: () => ({ queryCount, writes }),
    tier: (eventId: string | null, price = 0) => { committed.tier.eventId = eventId; committed.tier.price = price; },
  };
}

test("approval with no selected code preserves the entire matched partner", async () => {
  const f = fixture("code-1", true);
  await f.approve(null);
  assert.deepEqual(f.row(), f.before);
  assert.deepEqual(f.counts(), { queryCount: 0, writes: 0 });
});

test("first code stays unpublished, retains allowance, and commits only with approval", async () => {
  const f = fixture();
  await f.approve("code-1");
  assert.deepEqual(f.row().customBenefits, { compTicketAllotment: 4, partnerDiscountCodeId: "code-1" });
  assert.equal(f.row().publishCodeOnPartnerPage, false);
  assert.equal(f.counts().writes, 2);
});

test("a replay with an identical selected code leaves the published approval and row unchanged", async () => {
  const f = fixture("code-1", true);
  await f.approve("code-1");
  assert.deepEqual(f.row(), f.before);
  assert.equal(f.counts().writes, 0);
});

test("a reused partner cannot silently replace an existing code or its publication state", async () => {
  const f = fixture("code-1", true);
  await assert.rejects(f.approve("code-2"), /already has a linked code/);
  assert.deepEqual(f.row(), f.before);
  assert.equal(f.counts().writes, 0);
});

test("a later provisioning failure rolls back the new link and publication flag", async () => {
  const f = fixture(null, true);
  await assert.rejects(f.approve("code-1", { failAfter: true }), /later approval step failed/);
  assert.deepEqual(f.row(), f.before);
  assert.equal(f.counts().writes, 2);
});

test("a newly initialized link clears a stale public flag without changing other benefits", async () => {
  const f = fixture(null, true);
  await f.approve("code-1");
  assert.equal(f.row().publishCodeOnPartnerPage, false);
  assert.deepEqual(f.row().customBenefits, { compTicketAllotment: 4, partnerDiscountCodeId: "code-1" });
});

test("a failed benefits write leaves even the earlier publication-flag write uncommitted", async () => {
  const f = fixture(null, true);
  await assert.rejects(f.approve("code-1", { failBenefitsWrite: true }), /benefits write failed/);
  assert.deepEqual(f.row(), f.before);
  assert.equal(f.counts().writes, 2);
});

for (const code of ["elsewhere", "scholarship", "missing"]) {
  test(`approval refuses an ineligible selected code (${code})`, async () => {
    const f = fixture();
    await assert.rejects(f.approve(code), /Discount code not found/);
    assert.deepEqual(f.row(), f.before);
    assert.equal(f.counts().writes, 0);
  });
}

test("a code already used by another same-event partner is refused", async () => {
  const f = fixture();
  f.peers.push({ ...structuredClone(f.before), id: "partner-2", customBenefits: { partnerDiscountCodeId: "code-1" } });
  await assert.rejects(f.approve("code-1"), /already linked to another partner/);
  assert.deepEqual(f.row(), f.before);
  assert.equal(f.counts().writes, 0);
});

test("a foreign event, foreign tier or paid tier is refused before writing", async () => {
  const f = fixture();
  await assert.rejects(f.approve("code-1", { eventId: "event-2" }), /Sponsorship not found/);
  f.tier("event-2");
  await assert.rejects(f.approve("code-1"), /Community partner not found/);
  f.tier("event-1", 500);
  await assert.rejects(f.approve("code-1"), /Community partner not found/);
  assert.equal(f.counts().writes, 0);
});

test("an otherwise eligible global community tier remains compatible", async () => {
  const f = fixture();
  f.tier(null);
  await f.approve("code-1");
  assert.equal(f.row().customBenefits.partnerDiscountCodeId, "code-1");
});
