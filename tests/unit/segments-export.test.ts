/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  exportSegmentMembership,
  type SegmentExportDb,
} from "@/lib/segments-export";

const authMocks = vi.hoisted(() => ({
  requireAdminApi: vi.fn(),
  getCurrentUser: vi.fn(),
}));

const dbMocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  savedSegmentFindFirst: vi.fn(),
  registrationFindMany: vi.fn(),
  auditLogCreate: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdminApi: authMocks.requireAdminApi,
  getCurrentUser: authMocks.getCurrentUser,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: dbMocks.eventFindUnique },
    savedSegment: { findFirst: dbMocks.savedSegmentFindFirst },
    registration: { findMany: dbMocks.registrationFindMany },
    auditLog: { create: dbMocks.auditLogCreate },
  },
}));

import { GET } from "@/app/(admin)/organizer/events/[slug]/segments/export/route";

function makeDb(overrides: Partial<SegmentExportDb> = {}): SegmentExportDb {
  return {
    event: {
      findUnique: dbMocks.eventFindUnique,
    },
    savedSegment: {
      findFirst: dbMocks.savedSegmentFindFirst,
    },
    registration: {
      findMany: dbMocks.registrationFindMany,
    },
    auditLog: {
      create: dbMocks.auditLogCreate,
    },
    ...overrides,
  } as unknown as SegmentExportDb;
}

/** #423 definition shape (op/conditions, not type/combinator/children). */
const validDefinition = {
  op: "and",
  conditions: [
    {
      field: "status",
      op: "eq",
      value: "CONFIRMED",
    },
  ],
};

describe("exportSegmentMembership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.eventFindUnique.mockResolvedValue({
      id: "evt_a",
      slug: "ai-summit",
      name: "AI Summit",
      timezone: "America/New_York",
    });
    dbMocks.savedSegmentFindFirst.mockResolvedValue({
      id: "seg_1",
      name: "Confirmed attendees",
      definition: validDefinition,
      eventId: "evt_a",
    });
    dbMocks.registrationFindMany.mockResolvedValue([
      {
        id: "reg_1",
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
        organization: '=HYPERLINK("https://evil.test")',
        jobTitle: "Mathematician",
        status: "CONFIRMED",
        checkInAt: null,
        createdAt: new Date("2026-01-15T15:00:00.000Z"),
        ticketType: { name: "General" },
      },
    ]);
    dbMocks.auditLogCreate.mockResolvedValue({ id: "audit_1" });
  });

  it("exports formula-safe CSV and writes an audit log", async () => {
    // Cover each formula-injection lead char (= + - @) end-to-end through toCsv.
    dbMocks.registrationFindMany.mockResolvedValue([
      {
        id: "reg_1",
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
        organization: '=HYPERLINK("https://evil.test")',
        jobTitle: "+cmd|'/C calc'!A0",
        status: "CONFIRMED",
        checkInAt: null,
        createdAt: new Date("2026-01-15T15:00:00.000Z"),
        ticketType: { name: "@SUM(A1:A2)" },
      },
      {
        id: "reg_2",
        firstName: "-2+3",
        lastName: "Safe",
        email: "safe@example.com",
        organization: null,
        jobTitle: null,
        status: "CONFIRMED",
        checkInAt: null,
        createdAt: new Date("2026-01-14T15:00:00.000Z"),
        ticketType: { name: "General" },
      },
    ]);

    const result = await exportSegmentMembership(makeDb(), {
      eventSlug: "ai-summit",
      segmentId: "seg_1",
      actorId: "user_admin",
      ip: "203.0.113.10",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.filename).toMatch(/ai-summit-segment-confirmed-attendees\.csv/);
    expect(result.csv.startsWith("\uFEFF")).toBe(true);
    expect(result.csv).toContain("First Name,Last Name,Email");
    // Formula neutralization prefixes a single quote for = + - @ strings (#154/#475)
    expect(result.csv).toContain("'=HYPERLINK");
    expect(result.csv).toContain("'+cmd");
    expect(result.csv).toContain("'-2+3");
    expect(result.csv).toContain("'@SUM");
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBe(false);

    expect(dbMocks.savedSegmentFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "seg_1", eventId: "evt_a" },
      })
    );
    expect(dbMocks.registrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [{ eventId: "evt_a" }, { status: "CONFIRMED" }],
        },
      })
    );
    expect(dbMocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: "HUMAN",
        actorId: "user_admin",
        action: "segment.export_csv",
        entityType: "SavedSegment",
        entityId: "seg_1",
        ip: "203.0.113.10",
        diff: expect.objectContaining({
          eventId: "evt_a",
          rowCount: 2,
          truncated: false,
        }),
      }),
    });
  });

  it("enforces event isolation — segment from another event is not found", async () => {
    dbMocks.savedSegmentFindFirst.mockResolvedValue(null);

    const result = await exportSegmentMembership(makeDb(), {
      eventSlug: "ai-summit",
      segmentId: "seg_other_event",
      actorId: "user_admin",
    });

    expect(result).toEqual({
      ok: false,
      error: "Segment not found for this event",
      code: "not_found",
    });
    expect(dbMocks.registrationFindMany).not.toHaveBeenCalled();
    expect(dbMocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("signals truncation when membership exceeds the cap", async () => {
    dbMocks.registrationFindMany.mockResolvedValue(
      Array.from({ length: 3 }, (_, i) => ({
        id: `reg_${i}`,
        firstName: `F${i}`,
        lastName: `L${i}`,
        email: `u${i}@example.com`,
        organization: null,
        jobTitle: null,
        status: "CONFIRMED",
        checkInAt: null,
        createdAt: new Date("2026-01-15T15:00:00.000Z"),
        ticketType: { name: "General" },
      }))
    );

    const result = await exportSegmentMembership(makeDb(), {
      eventSlug: "ai-summit",
      segmentId: "seg_1",
      actorId: "user_admin",
      limit: 2,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBe(true);
    expect(result.result.note).toMatch(/capped at 2/i);
  });

  it("rejects invalid filter definitions without querying registrations", async () => {
    dbMocks.savedSegmentFindFirst.mockResolvedValue({
      id: "seg_bad",
      name: "Bad",
      definition: { status: "CONFIRMED" },
      eventId: "evt_a",
    });

    const result = await exportSegmentMembership(makeDb(), {
      eventSlug: "ai-summit",
      segmentId: "seg_bad",
      actorId: "user_admin",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("invalid_definition");
    expect(dbMocks.registrationFindMany).not.toHaveBeenCalled();
  });

  it("requires segmentId", async () => {
    const result = await exportSegmentMembership(makeDb(), {
      eventSlug: "ai-summit",
      segmentId: "   ",
      actorId: "user_admin",
    });

    expect(result).toEqual({
      ok: false,
      error: "segmentId is required",
      code: "bad_request",
    });
    expect(dbMocks.savedSegmentFindFirst).not.toHaveBeenCalled();
  });
});

describe("segment export route authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMocks.requireAdminApi.mockResolvedValue(null);
    authMocks.getCurrentUser.mockResolvedValue({
      id: "user_admin",
      role: "admin",
    });
    dbMocks.eventFindUnique.mockResolvedValue({
      id: "evt_a",
      slug: "ai-summit",
      name: "AI Summit",
      timezone: "UTC",
    });
    dbMocks.savedSegmentFindFirst.mockResolvedValue({
      id: "seg_1",
      name: "All confirmed",
      definition: validDefinition,
      eventId: "evt_a",
    });
    dbMocks.registrationFindMany.mockResolvedValue([]);
    dbMocks.auditLogCreate.mockResolvedValue({ id: "audit_1" });
  });

  it("returns 401 when requireAdminApi denies", async () => {
    authMocks.requireAdminApi.mockResolvedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 })
    );

    const response = await GET(
      new NextRequest(
        "http://localhost/organizer/events/ai-summit/segments/export?segmentId=seg_1"
      ),
      { params: Promise.resolve({ slug: "ai-summit" }) }
    );

    expect(response.status).toBe(401);
    expect(dbMocks.savedSegmentFindFirst).not.toHaveBeenCalled();
  });

  it("returns 403-style denial from requireAdminApi for non-admins", async () => {
    authMocks.requireAdminApi.mockResolvedValue(
      new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 })
    );

    const response = await GET(
      new NextRequest(
        "http://localhost/organizer/events/ai-summit/segments/export?segmentId=seg_1"
      ),
      { params: Promise.resolve({ slug: "ai-summit" }) }
    );

    expect(response.status).toBe(403);
  });

  it("returns CSV for an authorized admin", async () => {
    const response = await GET(
      new NextRequest(
        "http://localhost/organizer/events/ai-summit/segments/export?segmentId=seg_1"
      ),
      { params: Promise.resolve({ slug: "ai-summit" }) }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toMatch(/text\/csv/);
    expect(response.headers.get("Content-Disposition")).toMatch(
      /attachment; filename="/
    );
    // Response.text() strips UTF-8 BOM per fetch; check raw body bytes instead.
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes[0]).toBe(0xef);
    expect(bytes[1]).toBe(0xbb);
    expect(bytes[2]).toBe(0xbf);
    const body = new TextDecoder().decode(bytes.subarray(3));
    expect(body).toContain("First Name,Last Name,Email");
  });

  it("stores only the trusted address in the export audit row", async () => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    const rows: Record<string, unknown>[] = [];
    dbMocks.auditLogCreate.mockImplementation(async ({ data }) => {
      rows.push(data); return { id: 'audit' };
    });
    for (const prefix of ['203.0.113.5', '203.0.113.6']) {
      const response = await GET(new NextRequest(
        'https://example.test/organizer/events/ai-summit/segments/export?segmentId=seg_1',
        { headers: { 'x-forwarded-for': `${prefix}, 198.51.100.7`, 'x-real-ip': prefix,
          'x-vercel-forwarded-for': prefix, 'cf-connecting-ip': prefix } },
      ), { params: Promise.resolve({ slug: 'ai-summit' }) });
      expect(response.status).toBe(200);
    }
    expect(rows.map((row) => row.ip)).toEqual(['198.51.100.7', '198.51.100.7']);
  });

  it.each([['default', '', '0'], ['Vercel missing platform header', '1', '1']])(
    'exports with no forged address in audit evidence: %s', async (_label, vercel, hops) => {
      vi.stubEnv('VERCEL', vercel);
      vi.stubEnv('TRUSTED_PROXY_HOPS', hops);
      for (const ip of ['203.0.113.5', '203.0.113.6']) {
        const response = await GET(new NextRequest(
          'https://example.test/organizer/events/ai-summit/segments/export?segmentId=seg_1',
          { headers: { 'x-forwarded-for': ip, 'x-real-ip': ip, 'cf-connecting-ip': ip } },
        ), { params: Promise.resolve({ slug: 'ai-summit' }) });
        expect(response.status).toBe(200);
      }
      expect(dbMocks.auditLogCreate.mock.calls.map(([arg]) => arg.data.ip)).toEqual([null, null]);
      expect(JSON.stringify(dbMocks.auditLogCreate.mock.calls)).not.toContain('203.0.113.');
    },
  );

});

afterEach(() => vi.unstubAllEnvs());
