/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";
import {
  BEEHIIV_WEBINARS_API_CAPABILITIES,
  BeehiivWebinarsClient,
  createBeehiivWebinarsClient,
  getBeehiivWebinarsEnvStatus,
  isBeehiivWebinarOperationSupported,
  isBeehiivWebinarsConfigured,
  type BeehiivWebinarOperation,
  type BeehiivWebinarsClientOptions,
} from "@/lib/esp/beehiiv-webinars";

const SECRET_KEY = "bh_secret_test_key_do_not_leak";
const PUBLICATION_ID = "pub_test_123";

const CONFIGURED_ENV = {
  BEEHIIV_API_KEY: SECRET_KEY,
  BEEHIIV_PUBLICATION_ID: PUBLICATION_ID,
};

function assertNoSecretLeak(value: unknown): void {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain(SECRET_KEY);
  expect(serialized).not.toMatch(/bh_secret/i);
}

/** Enable one operation for happy-path HTTP tests. */
function enabled(
  operation: BeehiivWebinarOperation,
): BeehiivWebinarsClientOptions["capabilities"] {
  return {
    [operation]: {
      ...BEEHIIV_WEBINARS_API_CAPABILITIES[operation],
      supported: true,
    },
  };
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe("Beehiiv webinars capability documentation (#467)", () => {
  it("documents all intended operations and defaults them to unsupported", () => {
    const ops: BeehiivWebinarOperation[] = [
      "list_webinars",
      "get_webinar",
      "create_webinar",
      "update_webinar",
      "add_registrant",
      "list_registrants",
      "get_attendance",
    ];
    for (const op of ops) {
      expect(BEEHIIV_WEBINARS_API_CAPABILITIES[op]).toBeDefined();
      expect(BEEHIIV_WEBINARS_API_CAPABILITIES[op].supported).toBe(false);
      expect(BEEHIIV_WEBINARS_API_CAPABILITIES[op].pathTemplate).toContain(
        "{publicationId}",
      );
      expect(isBeehiivWebinarOperationSupported(op)).toBe(false);
    }
  });
});

describe("env gating", () => {
  it("treats missing credentials as not configured", () => {
    expect(isBeehiivWebinarsConfigured({})).toBe(false);
    expect(getBeehiivWebinarsEnvStatus({})).toBe("not_configured");
  });

  it("requires both API key and publication id", () => {
    expect(
      isBeehiivWebinarsConfigured({ BEEHIIV_API_KEY: SECRET_KEY }),
    ).toBe(false);
    expect(
      isBeehiivWebinarsConfigured({
        BEEHIIV_PUBLICATION_ID: PUBLICATION_ID,
      }),
    ).toBe(false);
    expect(isBeehiivWebinarsConfigured(CONFIGURED_ENV)).toBe(true);
    expect(getBeehiivWebinarsEnvStatus(CONFIGURED_ENV)).toBe("connected");
  });

  it("never puts the API key into status outputs", () => {
    assertNoSecretLeak(getBeehiivWebinarsEnvStatus(CONFIGURED_ENV));
    assertNoSecretLeak(isBeehiivWebinarsConfigured(CONFIGURED_ENV));
  });
});

describe("BeehiivWebinarsClient — not_configured (no network)", () => {
  it("returns not_configured for every method when env is empty", async () => {
    const fetchImpl = vi.fn();
    const client = createBeehiivWebinarsClient({
      env: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const results = await Promise.all([
      client.listWebinars(),
      client.getWebinar("w_1"),
      client.createWebinar({ name: "Demo" }),
      client.updateWebinar("w_1", { name: "Renamed" }),
      client.addRegistrant("w_1", { email: "a@example.com" }),
      client.listRegistrants("w_1"),
      client.getAttendance("w_1"),
    ]);

    for (const result of results) {
      expect(result.status).toBe("not_configured");
      if (result.status === "not_configured") {
        expect(result.message).toMatch(/BEEHIIV_API_KEY/i);
      }
      assertNoSecretLeak(result);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.getStatus()).toBe("not_configured");
  });
});

describe("BeehiivWebinarsClient — not_supported (default capabilities)", () => {
  it("returns not_supported without calling fetch when credentials exist", async () => {
    const fetchImpl = vi.fn();
    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const list = await client.listWebinars();
    expect(list.status).toBe("not_supported");
    if (list.status === "not_supported") {
      expect(list.operation).toBe("list_webinars");
      expect(list.message.length).toBeGreaterThan(0);
    }
    assertNoSecretLeak(list);

    const attendance = await client.getAttendance("w_1");
    expect(attendance.status).toBe("not_supported");
    if (attendance.status === "not_supported") {
      expect(attendance.operation).toBe("get_attendance");
    }

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.getStatus()).toBe("connected");
  });
});

describe("BeehiivWebinarsClient — happy path (capability override + mock fetch)", () => {
  it("lists webinars and maps DTO fields", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: [
          {
            id: "w_1",
            name: "ATA Live",
            status: "scheduled",
            starts_at: "2026-08-01T17:00:00Z",
            registration_url: "https://example.com/w/1",
            join_url: "https://example.com/w/1/live",
          },
        ],
      }),
    );

    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("list_webinars"),
    });

    const result = await client.listWebinars({ page: 1, limit: 10 });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toMatchObject({
        id: "w_1",
        name: "ATA Live",
        registrationUrl: "https://example.com/w/1",
        joinUrl: "https://example.com/w/1/live",
      });
    }
    assertNoSecretLeak(result);

    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string> },
    ];
    expect(url).toContain(
      `/publications/${PUBLICATION_ID}/webinars`,
    );
    expect(url).toContain("page=1");
    expect(init.method).toBe("GET");
    expect(init.headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
  });

  it("creates a webinar via POST", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(201, {
        data: { id: "w_new", name: "New webinar", status: "draft" },
      }),
    );

    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("create_webinar"),
    });

    const result = await client.createWebinar({
      name: "New webinar",
      startsAt: "2026-09-01T18:00:00Z",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.id).toBe("w_new");
      expect(result.data.name).toBe("New webinar");
    }
    assertNoSecretLeak(result);

    const [url, init] = fetchImpl.mock.calls[0] as [
      string,
      { method: string; body: string },
    ];
    expect(url).toMatch(/\/webinars$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toMatchObject({
      name: "New webinar",
      starts_at: "2026-09-01T18:00:00Z",
    });
  });

  it("gets a webinar by id", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: { id: "w_9", title: "Keyed title" },
      }),
    );

    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("get_webinar"),
    });

    const result = await client.getWebinar("w_9");
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.id).toBe("w_9");
      expect(result.data.name).toBe("Keyed title");
    }
  });

  it("updates a webinar via PATCH", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: { id: "w_1", name: "Updated" },
      }),
    );

    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("update_webinar"),
    });

    const result = await client.updateWebinar("w_1", { name: "Updated" });
    expect(result.status).toBe("ok");
    const [, init] = fetchImpl.mock.calls[0] as [
      string,
      { method: string },
    ];
    expect(init.method).toBe("PATCH");
  });

  it("adds and lists registrants", async () => {
    const addFetch = vi.fn().mockResolvedValue(
      jsonResponse(201, {
        data: {
          id: "reg_1",
          email: "attendee@example.com",
          first_name: "Ada",
        },
      }),
    );
    const addClient = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: addFetch as unknown as typeof fetch,
      capabilities: enabled("add_registrant"),
    });
    const added = await addClient.addRegistrant("w_1", {
      email: "attendee@example.com",
      firstName: "Ada",
    });
    expect(added.status).toBe("ok");
    if (added.status === "ok") {
      expect(added.data.email).toBe("attendee@example.com");
      expect(added.data.firstName).toBe("Ada");
    }
    assertNoSecretLeak(added);

    const listFetch = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: [{ id: "reg_1", email: "attendee@example.com" }],
      }),
    );
    const listClient = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: listFetch as unknown as typeof fetch,
      capabilities: enabled("list_registrants"),
    });
    const listed = await listClient.listRegistrants("w_1");
    expect(listed.status).toBe("ok");
    if (listed.status === "ok") {
      expect(listed.data[0]?.email).toBe("attendee@example.com");
    }
  });

  it("fetches attendance metrics", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: {
          registered_count: 40,
          attended_count: 28,
          recording_url: "https://example.com/replay",
        },
      }),
    );
    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("get_attendance"),
    });
    const result = await client.getAttendance("w_1");
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.registeredCount).toBe(40);
      expect(result.data.attendedCount).toBe(28);
      expect(result.data.recordingUrl).toBe("https://example.com/replay");
      expect(result.data.webinarId).toBe("w_1");
    }
    assertNoSecretLeak(result);
  });

  it("maps per-attendee rows + rollup fields on attendance payloads", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: {
          attended_count: 2,
          peak_concurrent: 3,
          avg_watch_time_seconds: 900,
          status: "ended",
          recording_url: "https://example.com/replay",
          attendees: [
            {
              registrant_id: "r1",
              email: "a@example.com",
              joined_at: "2026-07-23T18:00:00Z",
              left_at: "2026-07-23T18:20:00Z",
              watch_time_seconds: 1200,
            },
            {
              email: "b@example.com",
              watch_time_seconds: 600,
              attended: true,
            },
          ],
        },
      }),
    );
    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("get_attendance"),
    });
    const result = await client.getAttendance("w_1");
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.peakConcurrent).toBe(3);
      expect(result.data.avgWatchTimeSeconds).toBe(900);
      expect(result.data.status).toBe("ended");
      expect(result.data.attendees).toHaveLength(2);
      expect(result.data.attendees?.[0]).toMatchObject({
        registrantId: "r1",
        email: "a@example.com",
        watchTimeSeconds: 1200,
      });
    }
    assertNoSecretLeak(result);
  });
});

describe("BeehiivWebinarsClient — HTTP error mapping", () => {
  it("maps 401/403 to error without leaking the key", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(401, { message: "nope" }));
    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("list_webinars"),
    });
    const result = await client.listWebinars();
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.httpStatus).toBe(401);
      expect(result.message).toMatch(/unauthorized/i);
    }
    assertNoSecretLeak(result);
  });

  it("maps 404 to error", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(404, {}));
    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("get_webinar"),
    });
    const result = await client.getWebinar("missing");
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.httpStatus).toBe(404);
    }
    assertNoSecretLeak(result);
  });

  it("maps 5xx to error", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(503, {}));
    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("list_webinars"),
    });
    const result = await client.listWebinars();
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.httpStatus).toBe(503);
      expect(result.message).toMatch(/server error/i);
    }
    assertNoSecretLeak(result);
  });

  it("maps network failures to error", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("list_webinars"),
    });
    const result = await client.listWebinars();
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.message).toMatch(/could not reach beehiiv/i);
    }
    assertNoSecretLeak(result);
  });

  it("validates required method args without network", async () => {
    const fetchImpl = vi.fn();
    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("create_webinar"),
    });
    const emptyName = await client.createWebinar({ name: "  " });
    expect(emptyName.status).toBe("error");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
