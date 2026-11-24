/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Coverage for the admin-only Test Mode Server Actions
 * (`src/app/(admin)/organizer/admin/test-mode/actions.ts`) with mocked
 * auth/cookies/Prisma — proves:
 *   - `requireSiteAdmin()` gates both actions before any cookie or DB write
 *     (a non-admin/unauthenticated call never reaches either).
 *   - Entering / exiting writes the expected AuditLog rows (#742 hard gate).
 *   - #978 round-1 finding 2 regression: when the audit-log write fails,
 *     activation returns an error and NEITHER cookie is ever set.
 *   - The success path writes the audit record before setting cookies.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  auditLogCreate: vi.fn(),
  cookiesSet: vi.fn(),
  cookiesGet: vi.fn(),
  headersGet: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock("@/lib/event-permission", () => ({
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: { auditLog: { create: mocks.auditLogCreate } },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: mocks.cookiesSet,
    get: mocks.cookiesGet,
  }),
  headers: async () => ({ get: mocks.headersGet }),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  activateTestMode,
  deactivateTestMode,
} from "@/app/(admin)/organizer/admin/test-mode/actions";
import { issueTestModeToken } from "@/lib/test-mode-server";

const ADMIN_ID = "user_admin_1";

describe("activateTestMode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TEST_MODE_ENABLED = "true";
    delete process.env.VERCEL_ENV;
    delete process.env.NEXT_PUBLIC_APP_ENV;
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    mocks.requireAdmin.mockResolvedValue(ADMIN_ID);
    mocks.headersGet.mockReturnValue("localhost:3000");
    mocks.cookiesGet.mockReturnValue(undefined);
    mocks.auditLogCreate.mockResolvedValue({ id: "audit_1" });
  });

  it("calls requireSiteAdmin() before anything else (non-admin never reaches cookie or audit)", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(activateTestMode("attendee")).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.cookiesSet).not.toHaveBeenCalled();
  });

  it("writes AuditLog test_mode.enter with HUMAN actorId = admin and entityId = persona", async () => {
    const result = await activateTestMode("speaker");

    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result).toEqual({ ok: true, persona: "speaker" });
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        actorType: "HUMAN",
        actorId: ADMIN_ID,
        action: "test_mode.enter",
        entityType: "TestPersona",
        entityId: "speaker",
        diff: {
          persona: "speaker",
          fabricatedId: "test-mode-speaker",
        },
      },
    });
  });

  it("writes the audit record BEFORE either cookie on the success path", async () => {
    const callOrder: string[] = [];
    mocks.auditLogCreate.mockImplementation(async () => {
      callOrder.push("audit");
      return { id: "audit_1" };
    });
    mocks.cookiesSet.mockImplementation(() => {
      callOrder.push("cookie");
    });

    const result = await activateTestMode("attendee");

    expect(result).toEqual({ ok: true, persona: "attendee" });
    expect(callOrder).toEqual(["audit", "cookie", "cookie"]);
  });

  it("#978 finding 2 regression: an audit-write failure activates NOTHING — no cookie is ever set", async () => {
    mocks.auditLogCreate.mockRejectedValue(new Error("db unavailable"));

    const result = await activateTestMode("attendee");

    expect(result.ok).toBe(false);
    expect(mocks.cookiesSet).not.toHaveBeenCalled();
  });

  it("rejects an unknown persona before any audit or cookie write", async () => {
    const result = await activateTestMode("organizer");
    expect(result).toEqual({ ok: false, error: "Unknown test persona." });
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.cookiesSet).not.toHaveBeenCalled();
  });

  it("rejects activation when the feature is disabled, before any audit or cookie write", async () => {
    process.env.TEST_MODE_ENABLED = "false";
    const result = await activateTestMode("attendee");
    expect(result.ok).toBe(false);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.cookiesSet).not.toHaveBeenCalled();
  });
});

describe("deactivateTestMode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TEST_MODE_ENABLED = "true";
    delete process.env.VERCEL_ENV;
    delete process.env.NEXT_PUBLIC_APP_ENV;
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    mocks.requireAdmin.mockResolvedValue(ADMIN_ID);
    mocks.headersGet.mockReturnValue("localhost:3000");
    mocks.cookiesGet.mockReturnValue(undefined);
    mocks.auditLogCreate.mockResolvedValue({ id: "audit_1" });
  });

  it("calls requireSiteAdmin() before anything else (non-admin never reaches cookie or audit)", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(deactivateTestMode()).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.cookiesSet).not.toHaveBeenCalled();
  });

  it("writes AuditLog test_mode.exit with HUMAN actorId = admin and entityId of the exited persona", async () => {
    const token = issueTestModeToken("volunteer", ADMIN_ID)!;
    mocks.cookiesGet.mockImplementation((name: string) => {
      if (name === "cos-test-mode-session") return { value: token };
      if (name === "cos-test-mode-active") return { value: "volunteer" };
      return undefined;
    });

    const result = await deactivateTestMode();

    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result).toEqual({ ok: true });
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        actorType: "HUMAN",
        actorId: ADMIN_ID,
        action: "test_mode.exit",
        entityType: "TestPersona",
        entityId: "volunteer",
        diff: {
          persona: "volunteer",
          fabricatedId: "test-mode-volunteer",
        },
      },
    });
  });

  it("writes AuditLog test_mode.exit with entityId none when no persona cookie is present", async () => {
    mocks.cookiesGet.mockReturnValue(undefined);

    await deactivateTestMode();

    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        actorType: "HUMAN",
        actorId: ADMIN_ID,
        action: "test_mode.exit",
        entityType: "TestPersona",
        entityId: "none",
        diff: { persona: null },
      },
    });
  });

  it("still clears both cookies even when the audit write fails (never trap an admin in an active bypass)", async () => {
    mocks.auditLogCreate.mockRejectedValue(new Error("db unavailable"));
    const result = await deactivateTestMode();
    expect(result).toEqual({ ok: true });
    expect(mocks.cookiesSet).toHaveBeenCalledTimes(2);
  });
});
