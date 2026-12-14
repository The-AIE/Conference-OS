/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";
import * as actions from "@/app/(admin)/organizer/events/[slug]/crm/actions";

const state = vi.hoisted(() => ({ admin: vi.fn(), findEvent: vi.fn(), decide: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/auth", async original => ({ ...await original<typeof import("@/lib/auth")>(), requireAdmin: state.admin }));
vi.mock("@/lib/db", () => ({ prisma: { event: { findUnique: state.findEvent } } }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: state.log, warn: state.log }) }));
vi.mock("@/lib/crm/contact-spine", async original => ({
  ...await original<typeof import("@/lib/crm/contact-spine")>(),
  getSiteOrganizationId: async () => "organization",
  acceptCrmContactCollision: state.decide, rejectCrmContactCollision: state.decide, skipCrmContactCollision: state.decide,
}));
beforeEach(() => {
  vi.clearAllMocks();
  state.admin.mockResolvedValue("organizer");
  state.findEvent.mockResolvedValue({ id: "event" });
  state.decide.mockRejectedValue(new Error("sentinel-private-service-text"));
});
for (const [name, action, failure] of [
  ["accept", actions.acceptCrmContactCollisionAction, "Accept failed"],
  ["reject", actions.rejectCrmContactCollisionAction, "Reject failed"],
  ["skip", actions.skipCrmContactCollisionAction, "Skip failed"],
] as const) {
  for (const path of ["/sign-in", "/unauthorized"]) {
    it(`${name} preserves the framework ${path} redirect without collision failure logging`, async () => {
      state.admin.mockImplementation(async () => redirect(path));
      await expect(action("event", "collision", "token")).rejects.toMatchObject({ digest: `NEXT_REDIRECT;replace;${path};307;` });
      expect(state.findEvent).not.toHaveBeenCalled();
      expect(state.decide).not.toHaveBeenCalled();
      expect(state.log).not.toHaveBeenCalled();
    });
  }
  it(`${name} maps ordinary service failures to a fixed private result`, async () => {
    expect(await action("event", "collision", "token")).toEqual({ success: false, error: failure });
    expect(state.log.mock.calls).toEqual([["Collision decision failed", { code: "CRM_COLLISION_DECISION_FAILED" }]]);
    expect(JSON.stringify(state.log.mock.calls)).not.toContain("sentinel-private-service-text");
  });
}
