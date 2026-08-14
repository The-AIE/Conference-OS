/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdminApi: vi.fn(),
  reviewUpdate: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdminApi: mocks.requireAdminApi,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    sessionReview: {
      update: mocks.reviewUpdate,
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
    vi.clearAllMocks();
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
