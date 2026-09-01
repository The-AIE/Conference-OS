/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1798 Phase C1 — AI Space Jam demo coverage for group registration,
 * hybrid/virtual sessions, and inert broadcast campaigns. Assert against
 * seed source (readFileSync) so we never need a live database.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SEED = join(ROOT, "scripts", "seed-ai-space-jam.ts");
const src = readFileSync(SEED, "utf8");

function sliceConst(name: string): string {
  const start = src.indexOf(name);
  expect(start, `missing ${name}`).toBeGreaterThan(-1);
  const end = src.indexOf("];", start);
  expect(end, `unclosed ${name}`).toBeGreaterThan(start);
  return src.slice(start, end + 2);
}

describe("AI Space Jam group / virtual / broadcast seed (#1798)", () => {
  it("creates one paid ACTIVE group order with mixed claimed and unclaimed seats", () => {
    expect(src).toContain("prisma.groupOrder.create");
    expect(src).toContain("prisma.groupSeat.create");
    expect(src).toMatch(/GROUP_BLOCK_QUANTITY\s*=\s*5/);
    expect(src).toContain('paymentMethod: "STRIPE"');
    expect(src).toContain('paymentStatus: "PAID"');
    expect(src).toContain('status: "ACTIVE"');

    const seatsBlock = sliceConst("const GROUP_BLOCK_SEATS:");
    const claimed = [...seatsBlock.matchAll(/claimed:\s*true/g)];
    const unclaimed = [...seatsBlock.matchAll(/claimed:\s*false/g)];
    expect(claimed).toHaveLength(3);
    expect(unclaimed).toHaveLength(2);
    expect(seatsBlock).toContain('firstName: "Unclaimed"');
    expect(seatsBlock).toContain('lastName: "Seat 4"');
    expect(seatsBlock).toContain('lastName: "Seat 5"');
  });

  it("consumes ticket inventory the same way other paid registrations do", () => {
    expect(src).toContain("sold: { increment: GROUP_BLOCK_QUANTITY }");
    expect(src).toContain('ticketTypeId: groupTicket.id');
    expect(src).toContain("paidAmountCents: groupTicket.price");
  });

  it("attaches VirtualSession rows to existing high-profile sessions only", () => {
    expect(src).toContain("prisma.virtualSession.create");
    expect(src).toContain('provider: "YOUTUBE_LIVE"');
    expect(src).toContain('provider: "ZOOM"');
    expect(src).toContain('status: "SCHEDULED"');
    expect(src).toContain(
      "Hybrid seed expected existing session",
    );

    const sessionsBlock = sliceConst("const SESSIONS: SessionBlueprint[]");
    const hybridBlock = sliceConst("const HYBRID_SESSIONS:");
    const hybridTitles = [
      ...hybridBlock.matchAll(/title:\s*"([^"]+)"/g),
    ].map((m) => m[1]!);
    expect(hybridTitles.length).toBeGreaterThanOrEqual(2);
    for (const title of hybridTitles) {
      expect(
        sessionsBlock.includes(`title: "${title}"`),
        `hybrid title is not an existing SESSIONS row: ${title}`,
      ).toBe(true);
    }
  });

  it("seeds a SENT broadcast and a DRAFT, and never enqueues a send", () => {
    expect(src).toContain("prisma.broadcast.create");
    expect(src).toContain("prisma.broadcastRecipient.createMany");
    expect(src).toContain('status: "SENT"');
    expect(src).toContain('status: "DRAFT"');
    expect(src).toContain('audienceLabel: "All confirmed attendees"');
    expect(src).not.toContain("inngest.send");
    expect(src).not.toMatch(/from ["'][^"']*inngest[^"']*["']/);
    expect(src).not.toContain("enqueueBroadcastSend");
    expect(src).not.toContain("broadcast/send.requested");
    expect(src).not.toMatch(/from ["']resend["']/);
  });

  it("wipes group, virtual, and broadcast rows event-scoped before recreate", () => {
    expect(src).toContain("prisma.groupOrder.deleteMany");
    expect(src).toContain("prisma.groupSeat.deleteMany");
    expect(src).toContain("prisma.virtualSession.deleteMany");
    expect(src).toContain("prisma.broadcast.deleteMany");
    expect(src).toContain("where: { groupOrder: { eventId } }");
    expect(src).toContain("where: { session: { eventId } }");
  });
});
