/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdminApi: vi.fn(),
  reviewUpdate: vi.fn(),
  reviewFind: vi.fn(),
  txReviewFind: vi.fn(),
  txReviewUpdate: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdminApi: mocks.requireAdminApi,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({
      sessionReview: {
        findFirst: mocks.txReviewFind,
        updateMany: mocks.txReviewUpdate,
      },
    }),
    sessionReview: {
      update: mocks.reviewUpdate,
      findFirst: mocks.reviewFind,
    },
  },
}));

import { PATCH } from "@/app/api/admin/reviews/[id]/route";

function patchRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/reviews/rev_1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: "rev_1" }) };

describe("PATCH /api/admin/reviews/[id] (#1327)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.reviewFind.mockResolvedValue({ session: { eventId: "event-a" } });
    mocks.requireAdminApi.mockResolvedValue(null);
    mocks.reviewUpdate.mockResolvedValue({ id: "rev_1", status: "PENDING" });
  });

  it("JSON null throws like origin/main and becomes 500, not a no-op", async () => {
    const res = await PATCH(patchRequest(null), params);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({
      code: "ERR_API_004",
    });
    expect(mocks.reviewUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ["string", "noop"],
    ["number", 1],
    ["boolean", true],
    ["array", []],
  ] as const)("JSON %s body no-ops like the old field access", async (_kind, body) => {
    const res = await PATCH(patchRequest(body), params);
    expect(res.status).toBe(200);
    expect(mocks.reviewUpdate).toHaveBeenCalledWith({
      where: { id: "rev_1" },
      data: {},
    });
  });
});


describe("PATCH moderation concurrent deletion (#176)", () => {
  const current = { id: "rev_1", status: "APPROVED", isHighlighted: false };
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireAdminApi.mockResolvedValue(null);
    mocks.reviewFind.mockResolvedValue({ session: { eventId: "event-a" } });
    mocks.txReviewUpdate.mockResolvedValue({ count: 1 });
  });

  it("returns the established 404 when deleted before the moderation read", async () => {
    mocks.txReviewFind.mockResolvedValue(null);
    const res = await PATCH(patchRequest({ status: "APPROVED" }), params);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ code: "ERR_DB_003", error: "Record not found" });
    expect(mocks.txReviewUpdate).not.toHaveBeenCalled();
  });

  it("preserves unrelated moderation failures as 500", async () => {
    mocks.txReviewFind.mockRejectedValue(new Error("Unexpected moderation failure"));
    const res = await PATCH(patchRequest({ status: "APPROVED" }), params);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({ code: "ERR_API_004" });
  });

  it("returns the established 404 when deleted before the scalar reread", async () => {
    mocks.txReviewFind.mockResolvedValueOnce(current).mockResolvedValueOnce(current).mockResolvedValueOnce(null);
    const res = await PATCH(patchRequest({ status: "APPROVED" }), params);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ code: "ERR_DB_003", error: "Record not found" });
    expect(mocks.txReviewFind).toHaveBeenLastCalledWith({ where: { id: "rev_1", session: { eventId: "event-a" } } });
    expect(mocks.txReviewUpdate).toHaveBeenCalledWith({ where: { id: "rev_1", session: { eventId: "event-a" }, status: "APPROVED" }, data: { status: "APPROVED", isHighlighted: undefined } });
  });

  it("preserves the scalar response when the unchanged review is still present", async () => {
    const scalar = { ...current, sessionId: "session-a", attendeeId: null, rating: 5, comment: "Useful session" };
    mocks.txReviewFind.mockResolvedValueOnce(current).mockResolvedValueOnce(current).mockResolvedValueOnce(scalar);
    const res = await PATCH(patchRequest({ status: "APPROVED" }), params);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual(scalar);
    expect(mocks.txReviewFind).toHaveBeenLastCalledWith({ where: { id: "rev_1", session: { eventId: "event-a" } } });
    expect(mocks.txReviewUpdate).toHaveBeenCalledWith({ where: { id: "rev_1", session: { eventId: "event-a" }, status: "APPROVED" }, data: { status: "APPROVED", isHighlighted: undefined } });
  });
});
