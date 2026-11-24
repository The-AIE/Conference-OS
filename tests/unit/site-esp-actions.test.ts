/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  upsertSiteIntegrationSettings: vi.fn(),
  seedSiteSettingsFromFingerprintKey: vi.fn(),
  testBeehiivConnection: vi.fn(),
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

vi.mock("@/lib/site-integration-settings", () => ({
  upsertSiteIntegrationSettings: mocks.upsertSiteIntegrationSettings,
  seedSiteSettingsFromFingerprintKey: mocks.seedSiteSettingsFromFingerprintKey,
}));

vi.mock("@/lib/esp/beehiiv-connection", async () => {
  const actual = await vi.importActual<
    // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
    typeof import("@/lib/esp/beehiiv-connection")
  >("@/lib/esp/beehiiv-connection");
  return {
    ...actual,
    testBeehiivConnection: mocks.testBeehiivConnection,
  };
});

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  resolveEspDivergenceAction,
  updateSiteEspConfigAction,
} from "@/app/(admin)/organizer/admin/esp/actions";

function form(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) {
    fd.set(k, v);
  }
  return fd;
}

describe("site ESP admin actions (#658)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.upsertSiteIntegrationSettings.mockResolvedValue({
      id: "sis_1",
      espEnabled: true,
      espProvider: "BEEHIIV",
      espListId: "pub_x",
      webinarApiKeyConfigured: false,
      webinarApiKeyLast4: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  it("rejects non-admin before writing", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));
    const result = await updateSiteEspConfigAction(
      form({
        espEnabled: "on",
        espProvider: "BEEHIIV",
        espListId: "pub_x",
      }),
    );
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.upsertSiteIntegrationSettings).not.toHaveBeenCalled();
  });

  it("persists site ESP binding without smuggling secret field names into errors", async () => {
    const result = await updateSiteEspConfigAction(
      form({
        espEnabled: "on",
        espProvider: "BEEHIIV",
        espListId: "pub_exampleconf",
        webinarApiKey: "new-webinar-key-abc",
        apiKey: "bh_live_should_be_ignored",
      }),
    );
    expect(result.success).toBe(true);
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.upsertSiteIntegrationSettings).toHaveBeenCalledWith({
      espEnabled: true,
      espProvider: "BEEHIIV",
      espListId: "pub_exampleconf",
      webinarApiKey: "new-webinar-key-abc",
    });
    expect(JSON.stringify(result)).not.toContain("bh_live");
  });

  it("does not clear webinar key when field is blank (keep existing)", async () => {
    await updateSiteEspConfigAction(
      form({
        espEnabled: "on",
        espProvider: "BEEHIIV",
        espListId: "pub_x",
        webinarApiKey: "",
      }),
    );
    expect(mocks.upsertSiteIntegrationSettings).toHaveBeenCalledWith({
      espEnabled: true,
      espProvider: "BEEHIIV",
      espListId: "pub_x",
    });
  });

  it("clears webinar key when clearWebinarApiKey is set", async () => {
    await updateSiteEspConfigAction(
      form({
        espEnabled: "on",
        espProvider: "BEEHIIV",
        espListId: "pub_x",
        clearWebinarApiKey: "on",
      }),
    );
    expect(mocks.upsertSiteIntegrationSettings).toHaveBeenCalledWith({
      espEnabled: true,
      espProvider: "BEEHIIV",
      espListId: "pub_x",
      webinarApiKey: null,
    });
  });

  it("resolveEspDivergenceAction requires admin and seeds from fingerprint", async () => {
    mocks.seedSiteSettingsFromFingerprintKey.mockResolvedValue({
      ok: true,
      settings: {
        id: "sis_2",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_1",
        webinarApiKeyConfigured: true,
        webinarApiKeyLast4: "cret",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });

    const result = await resolveEspDivergenceAction('{"espEnabled":true}');
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result.success).toBe(true);
    expect(mocks.seedSiteSettingsFromFingerprintKey).toHaveBeenCalledWith(
      '{"espEnabled":true}',
    );
  });

  it("resolveEspDivergenceAction rejects non-admin", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("nope"));
    const result = await resolveEspDivergenceAction("any");
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.seedSiteSettingsFromFingerprintKey).not.toHaveBeenCalled();
  });
});
