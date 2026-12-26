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
      communityPartnerApplication: { updateMany: typeof m.updateMany };
    }) => Promise<unknown>) => fn({
      $queryRaw: m.queryRaw,
      communityPartnerApplication: { updateMany: m.updateMany },
    }),
    communityPartnerApplication: { findFirst: m.findFirst },
  },
}));

import { declineApplication } from "@/lib/community-partner-application-review";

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
