/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  access: vi.fn(),
  updateMany: vi.fn(),
  findFirst: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/event-member", () => ({
  requireEventMemberAction: (...args: unknown[]) => m.access(...args),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: async (fn: (tx: {
      $queryRaw: typeof m.queryRaw;
      communityPartnerApplication: { updateMany: typeof m.updateMany; findFirst: typeof m.findFirst };
    }) => Promise<unknown>) => fn({
      $queryRaw: m.queryRaw,
      communityPartnerApplication: { updateMany: m.updateMany, findFirst: m.findFirst },
    }),
    communityPartnerApplication: { findFirst: m.findFirst },
  },
}));

import { declineApplication, getApplicationForReview } from "@/lib/community-partner-application-review";

beforeEach(() => {
  vi.clearAllMocks();
  m.queryRaw.mockResolvedValue([{ id: "m" }]);
  m.updateMany.mockResolvedValue({ count: 1 });
  m.findFirst.mockResolvedValue({
    id: "app-1", groupName: "River Guild", website: null, description: null, status: "DECLINED",
    createdAt: new Date(), reviewedBy: "admin-1", reviewedAt: new Date(), organizers: [],
    event: { demoMode: false },
  });
});

describe("declineApplication site-admin recheck", () => {
  it("refuses a site-admin decline when the Clerk role is gone before the write", async () => {
    m.access
      .mockResolvedValueOnce({ kind: "global_admin", clerkUserId: "admin-1", eventMemberRole: null })
      .mockResolvedValueOnce(null);
    expect(await declineApplication({ eventId: "event-1", applicationId: "app-1" }))
      .toEqual({ ok: false, reason: "forbidden" });
    expect(m.updateMany).not.toHaveBeenCalled();
  });
});

describe("getApplicationForReview site-admin recheck", () => {
  it("refuses a site-admin read when the Clerk role is gone before the query", async () => {
    m.access
      .mockResolvedValueOnce({ kind: "global_admin", clerkUserId: "admin-1", eventMemberRole: null })
      .mockResolvedValueOnce(null);
    expect(await getApplicationForReview({ eventId: "event-1", applicationId: "app-1" }))
      .toEqual({ ok: false, reason: "forbidden" });
    expect(m.findFirst).not.toHaveBeenCalled();
  });

  it("refuses a member read when the account no longer resolves to the same grant", async () => {
    m.access
      .mockResolvedValueOnce({ kind: "member", clerkUserId: "user-1", eventMemberRole: "ADMIN", memberId: "m" })
      .mockResolvedValueOnce({ kind: "member", clerkUserId: "user-1", eventMemberRole: "ADMIN", memberId: "other" });
    expect(await getApplicationForReview({ eventId: "event-1", applicationId: "app-1" }))
      .toEqual({ ok: false, reason: "forbidden" });
    expect(m.queryRaw).toHaveBeenCalledTimes(1);
    expect(m.findFirst).not.toHaveBeenCalled();
  });
});
