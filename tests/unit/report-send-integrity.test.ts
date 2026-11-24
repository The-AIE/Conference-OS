/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  reportFindUnique: vi.fn(),
  reportUpdate: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    promoterReport: {
      findUnique: mocks.reportFindUnique,
      update: mocks.reportUpdate,
    },
  },
}));

import { sendReportAction } from "../../src/app/(admin)/organizer/events/[slug]/reports/actions";

describe("sendReportAction (#299 — no fake send)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.reportFindUnique.mockResolvedValue({
      id: "rep_1",
      promoterEmail: "p@example.com",
      promoterName: "Pat",
      token: "tok_abc",
      event: { slug: "demo-event", name: "Demo Event" },
    });
  });

  it("does not mark the report sent and does not claim success", async () => {
    const result = await sendReportAction("rep_1", "demo-event");
    // Email is not wired — must never report success or set sentAt.
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/copy link/i);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo-event",
    });
    expect(mocks.reportUpdate).not.toHaveBeenCalled();
  });

  it("still guards event ownership before anything else", async () => {
    const result = await sendReportAction("rep_1", "a-different-event");
    expect(result.success).toBe(false);
    expect(mocks.reportUpdate).not.toHaveBeenCalled();
  });

  it("returns unauthorized when requireEventPermission denies", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("no"));
    const result = await sendReportAction("rep_1", "demo-event");
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo-event",
    });
    expect(mocks.reportFindUnique).not.toHaveBeenCalled();
    expect(mocks.reportUpdate).not.toHaveBeenCalled();
  });
});
