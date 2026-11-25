/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  eventUpdate: vi.fn(),
  eventFindUnique: vi.fn(),
  bulkSyncEvent: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      update: mocks.eventUpdate,
      findUnique: mocks.eventFindUnique,
    },
  },
}));

vi.mock("@/lib/esp/sync", () => ({
  bulkSyncEvent: mocks.bulkSyncEvent,
}));

import {
  bulkSyncAction,
  testBeehiivConnectionAction,
  updateEspConfigAction,
} from "../../src/app/(admin)/organizer/events/[slug]/esp/actions";
import {
  getBeehiivApiKeyStatus,
  getBeehiivEnvConnectionStatus,
  parseEspConfigFormData,
  testBeehiivConnection,
  validateEspConfigInput,
} from "@/lib/esp/beehiiv-connection";

const SECRET_KEY = "bh_live_super_secret_key_do_not_leak_12345";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    fd.set(key, value);
  }
  return fd;
}

function assertNoSecretLeak(payload: unknown) {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain(SECRET_KEY);
  expect(serialized).not.toMatch(/bh_live_/i);
  if (payload && typeof payload === "object") {
    const keys = Object.keys(payload as object).map((k) => k.toLowerCase());
    expect(keys).not.toContain("apikey");
    expect(keys).not.toContain("api_key");
    expect(keys).not.toContain("token");
    expect(keys).not.toContain("secret");
    expect(keys).not.toContain("authorization");
  }
}

describe("parseEspConfigFormData / validateEspConfigInput", () => {
  it("parses non-secret fields and rejects secret field names", () => {
    const parsed = parseEspConfigFormData(
      form({
        espEnabled: "on",
        espProvider: "BEEHIIV",
        espListId: "pub_demo",
        apiKey: SECRET_KEY,
        BEEHIIV_API_KEY: SECRET_KEY,
      }),
    );

    expect(parsed.espEnabled).toBe(true);
    expect(parsed.espProvider).toBe("BEEHIIV");
    expect(parsed.espListId).toBe("pub_demo");
    expect(parsed.rejectedSecretFields).toEqual(
      expect.arrayContaining(["apiKey", "BEEHIIV_API_KEY"]),
    );
    assertNoSecretLeak(parsed);
  });

  it("requires provider and list id when enabled", () => {
    expect(
      validateEspConfigInput({
        espEnabled: true,
        espProvider: null,
        espListId: "pub_x",
      }),
    ).toEqual({
      ok: false,
      error: "Provider is required when ESP is enabled",
    });

    expect(
      validateEspConfigInput({
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: null,
      }),
    ).toEqual({
      ok: false,
      error: "List ID is required when ESP is enabled",
    });

    expect(
      validateEspConfigInput({
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_x",
      }),
    ).toEqual({ ok: true });
  });
});

describe("getBeehiivApiKeyStatus / env connection status", () => {
  it("reports not configured without exposing any key", () => {
    const status = getBeehiivApiKeyStatus({});
    expect(status.configured).toBe(false);
    expect(status.label).toBe("API key: not configured");
    expect(getBeehiivEnvConnectionStatus({})).toBe("not_configured");
    assertNoSecretLeak(status);
  });

  it("reports configured via deployment when env var is present", () => {
    const status = getBeehiivApiKeyStatus({ BEEHIIV_API_KEY: SECRET_KEY });
    expect(status.configured).toBe(true);
    expect(status.label).toBe(
      "API key: configured via deployment environment",
    );
    expect(status.label).not.toContain(SECRET_KEY);
    expect(getBeehiivEnvConnectionStatus({ BEEHIIV_API_KEY: SECRET_KEY })).toBe(
      "connected",
    );
    assertNoSecretLeak(status);
  });
});

describe("testBeehiivConnection helper", () => {
  it("returns not_configured when the env key is missing", async () => {
    const result = await testBeehiivConnection({
      publicationId: "pub_1",
      env: {},
      fetchImpl: vi.fn(),
    });
    expect(result.status).toBe("not_configured");
    assertNoSecretLeak(result);
  });

  it("returns error when publication id is missing", async () => {
    const result = await testBeehiivConnection({
      env: { BEEHIIV_API_KEY: SECRET_KEY },
      fetchImpl: vi.fn(),
    });
    expect(result.status).toBe("error");
    expect(result.message).toMatch(/publication\/list id/i);
    assertNoSecretLeak(result);
  });

  it("returns connected on a successful probe and never returns the key", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
    });

    const result = await testBeehiivConnection({
      publicationId: "pub_1",
      env: { BEEHIIV_API_KEY: SECRET_KEY },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({
      status: "connected",
      message: "Successfully connected to Beehiiv.",
    });
    assertNoSecretLeak(result);

    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0] as [
      string,
      { headers: Record<string, string> },
    ];
    expect(url).toContain("/publications/pub_1");
    // The key is used only in the Authorization header of the outbound request
    // — it must not appear in the returned payload (asserted above).
    expect(init.headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
  });

  it("maps unauthorized HTTP responses to error without leaking the key", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
    });

    const result = await testBeehiivConnection({
      publicationId: "pub_1",
      env: { BEEHIIV_API_KEY: SECRET_KEY },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.status).toBe("error");
    expect(result.message).toMatch(/unauthorized/i);
    assertNoSecretLeak(result);
  });

  it("maps network failures to error without leaking the key", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network down"));

    const result = await testBeehiivConnection({
      publicationId: "pub_1",
      env: { BEEHIIV_API_KEY: SECRET_KEY },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.status).toBe("error");
    expect(result.message).toMatch(/could not reach beehiiv/i);
    assertNoSecretLeak(result);
  });
});

describe("updateEspConfigAction (#658 deprecated event write path)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.eventUpdate.mockResolvedValue({ id: "evt_1" });
  });

  it("rejects event-level ESP writes and points admins to site admin", async () => {
    const result = await updateEspConfigAction(
      form({
        espEnabled: "on",
        espProvider: "BEEHIIV",
        espListId: "pub_exampleconf",
        apiKey: SECRET_KEY,
        token: SECRET_KEY,
      }),
      "demo-event",
    );

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Site Admin → ESP/i);
    assertNoSecretLeak(result);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo-event",
    });
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it("returns unauthorized without calling prisma", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("nope"));

    const result = await updateEspConfigAction(
      form({
        espEnabled: "on",
        espProvider: "BEEHIIV",
        espListId: "pub_x",
      }),
      "demo-event",
    );

    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo-event",
    });
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });
});

describe("testBeehiivConnectionAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.eventFindUnique.mockResolvedValue({ espListId: "pub_from_event" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, status: 200 }),
    );
  });

  it("uses the env-gated key and never returns it", async () => {
    const previous = process.env.BEEHIIV_API_KEY;
    process.env.BEEHIIV_API_KEY = SECRET_KEY;

    try {
      const result = await testBeehiivConnectionAction(
        "demo-event",
        "pub_override",
      );

      expect(result.success).toBe(true);
      expect(result.status).toBe("connected");
      expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
        eventSlug: "demo-event",
      });
      assertNoSecretLeak(result);

      const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
      expect(fetchMock).toHaveBeenCalledOnce();
      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toContain("pub_override");
    } finally {
      if (previous === undefined) {
        delete process.env.BEEHIIV_API_KEY;
      } else {
        process.env.BEEHIIV_API_KEY = previous;
      }
    }
  });

  it("returns not_configured when the env key is absent", async () => {
    const previous = process.env.BEEHIIV_API_KEY;
    delete process.env.BEEHIIV_API_KEY;

    try {
      const result = await testBeehiivConnectionAction("demo-event", "pub_x");
      expect(result.status).toBe("not_configured");
      expect(result.success).toBe(false);
      assertNoSecretLeak(result);
    } finally {
      if (previous !== undefined) {
        process.env.BEEHIIV_API_KEY = previous;
      }
    }
  });

  it("does not read the event when requireEventPermission denies", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("nope"));
    const result = await testBeehiivConnectionAction("demo-event", "pub_x");
    expect(result).toEqual({
      success: false,
      status: "error",
      message: "Unauthorized",
      error: "Unauthorized",
    });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo-event",
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });
});

describe("bulkSyncAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.bulkSyncEvent.mockResolvedValue({ synced: 2, total: 2, errors: [] });
  });

  it("does not sync when requireEventPermission denies", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("nope"));
    const result = await bulkSyncAction("demo-event");
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo-event",
    });
    expect(mocks.bulkSyncEvent).not.toHaveBeenCalled();
  });

  it("syncs only after the event slug ref", async () => {
    const result = await bulkSyncAction("demo-event");
    expect(result).toEqual({ success: true, synced: 2, total: 2 });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo-event",
    });
    expect(mocks.bulkSyncEvent).toHaveBeenCalledWith("demo-event");
  });
});
