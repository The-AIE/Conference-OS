/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuthorized: vi.fn(),
  getInstallUpdateStatus: vi.fn(),
  promoteInstall: vi.fn(),
}));

vi.mock("@/lib/authz", () => ({
  requireAuthorized: mocks.requireAuthorized,
}));

vi.mock("@/lib/install-updates", () => ({
  getInstallUpdateStatus: mocks.getInstallUpdateStatus,
  promoteInstall: mocks.promoteInstall,
}));

import {
  loadInstallUpdateStatus,
  requestInstallUpdate,
} from "../../src/app/(admin)/organizer/admin/updates/actions";

describe("Updates panel server actions (#1096)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuthorized.mockResolvedValue("admin-1");
    mocks.getInstallUpdateStatus.mockResolvedValue({ state: "up_to_date" });
    mocks.promoteInstall.mockResolvedValue({
      ok: true,
      state: "building",
      previousSha: "aaa",
      targetSha: "bbb",
      promotionSha: "ccc",
      pinBranch: "ata/release",
      message: "started",
    });
  });

  it("rejects status load without organizer:admin and does not query GitHub", async () => {
    mocks.requireAuthorized.mockRejectedValue(new Error("Unauthorized"));
    const result = await loadInstallUpdateStatus();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/Unauthorized/i);
    expect(mocks.getInstallUpdateStatus).not.toHaveBeenCalled();
  });

  it("rejects promote without organizer:admin and does not write the pin", async () => {
    mocks.requireAuthorized.mockRejectedValue(new Error("Unauthorized"));
    const result = await requestInstallUpdate();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/Unauthorized/i);
      expect(result.stillServingMessage).toMatch(/still serving/i);
    }
    expect(mocks.promoteInstall).not.toHaveBeenCalled();
  });

  it("promote action always confirms (same gates as the UI button, not a shortcut)", async () => {
    await requestInstallUpdate();
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin");
    expect(mocks.promoteInstall).toHaveBeenCalledWith({
      confirm: true,
      actor: { actorType: "HUMAN", actorId: "admin-1" },
    });
  });
});
