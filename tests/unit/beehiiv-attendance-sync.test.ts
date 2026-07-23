/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";
import {
  buildRegistrationUpdates,
  deriveSessionRollups,
  mapBeehiivStatusToVirtual,
  matchRegistration,
  normalizeEmail,
  resolveStatusTransition,
  syncBeehiivAttendanceBatch,
  syncBeehiivAttendanceForSession,
  type BeehiivAttendanceSyncStore,
  type VirtualSessionAttendanceTarget,
} from "@/lib/esp/beehiiv-attendance-sync";
import {
  BEEHIIV_WEBINARS_API_CAPABILITIES,
  createBeehiivWebinarsClient,
  type BeehiivWebinarAttendance,
  type BeehiivWebinarsClient,
} from "@/lib/esp/beehiiv-webinars";

const SECRET_KEY = "bh_secret_attendance_test_key";
const PUBLICATION_ID = "pub_att_test";

const CONFIGURED_ENV = {
  BEEHIIV_API_KEY: SECRET_KEY,
  BEEHIIV_PUBLICATION_ID: PUBLICATION_ID,
};

function assertNoSecretLeak(value: unknown): void {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain(SECRET_KEY);
  expect(serialized).not.toMatch(/bh_secret/i);
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function sampleTarget(
  overrides: Partial<VirtualSessionAttendanceTarget> = {},
): VirtualSessionAttendanceTarget {
  return {
    id: "vs_1",
    provider: "BEEHIIV",
    externalId: "w_abc",
    status: "LIVE",
    recordingUrl: null,
    attendeeCount: null,
    peakConcurrent: null,
    avgWatchTime: null,
    registrations: [
      {
        id: "vr_1",
        email: "Ada@Example.com",
        externalId: "reg_ada",
        joinedAt: null,
        leftAt: null,
        watchTimeSeconds: null,
      },
      {
        id: "vr_2",
        email: "bob@example.com",
        externalId: null,
        joinedAt: null,
        leftAt: null,
        watchTimeSeconds: null,
      },
    ],
    ...overrides,
  };
}

function memoryStore(
  targets: VirtualSessionAttendanceTarget[],
): BeehiivAttendanceSyncStore & {
  registrationPatches: Array<{ id: string; data: unknown }>;
  sessionPatches: Array<{ id: string; data: unknown }>;
} {
  const registrationPatches: Array<{ id: string; data: unknown }> = [];
  const sessionPatches: Array<{ id: string; data: unknown }> = [];
  return {
    registrationPatches,
    sessionPatches,
    async listBeehiivSessions(options) {
      let list = targets;
      if (options?.virtualSessionId) {
        list = list.filter((t) => t.id === options.virtualSessionId);
      }
      return list.map((t) => ({
        ...t,
        registrations: t.registrations.map((r) => ({ ...r })),
      }));
    },
    async updateRegistration(id, data) {
      registrationPatches.push({ id, data });
    },
    async updateSession(id, data) {
      sessionPatches.push({ id, data });
    },
  };
}

describe("pure helpers", () => {
  it("normalizes emails", () => {
    expect(normalizeEmail("  Ada@Example.COM ")).toBe("ada@example.com");
  });

  it("maps Beehiiv status tokens", () => {
    expect(mapBeehiivStatusToVirtual("live")).toBe("LIVE");
    expect(mapBeehiivStatusToVirtual("in_progress")).toBe("LIVE");
    expect(mapBeehiivStatusToVirtual("ended")).toBe("ENDED");
    expect(mapBeehiivStatusToVirtual("completed")).toBe("ENDED");
    expect(mapBeehiivStatusToVirtual("scheduled")).toBeNull();
  });

  it("never clobbers CANCELLED and keeps ENDED sticky", () => {
    expect(
      resolveStatusTransition("CANCELLED", "live", { allowLiveStatus: true }),
    ).toBeNull();
    expect(
      resolveStatusTransition("ENDED", "live", { allowLiveStatus: true }),
    ).toBeNull();
    expect(
      resolveStatusTransition("SCHEDULED", "live", { allowLiveStatus: true }),
    ).toBe("LIVE");
    expect(
      resolveStatusTransition("SCHEDULED", "live", { allowLiveStatus: false }),
    ).toBeNull();
    expect(resolveStatusTransition("LIVE", "ended")).toBe("ENDED");
    expect(
      resolveStatusTransition("LIVE", null, {
        recordingUrl: "https://example.com/r",
        forceEnded: true,
      }),
    ).toBe("ENDED");
  });

  it("matches registrations by externalId then email", () => {
    const regs = sampleTarget().registrations;
    expect(
      matchRegistration(regs, { registrantId: "reg_ada", email: "other@x.com" })
        ?.id,
    ).toBe("vr_1");
    expect(
      matchRegistration(regs, { email: "bob@example.com" })?.id,
    ).toBe("vr_2");
    expect(matchRegistration(regs, { email: "nobody@example.com" })).toBeNull();
  });

  it("builds registration updates from attendance rows", () => {
    const updates = buildRegistrationUpdates(sampleTarget().registrations, [
      {
        registrantId: "reg_ada",
        email: "ada@example.com",
        joinedAt: "2026-07-23T18:00:00.000Z",
        leftAt: "2026-07-23T18:45:00.000Z",
        watchTimeSeconds: 2700,
      },
      {
        email: "bob@example.com",
        registrantId: "reg_bob",
        joinedAt: "2026-07-23T18:05:00.000Z",
        watchTimeSeconds: 600,
      },
    ]);
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({
      id: "vr_1",
      watchTimeSeconds: 2700,
    });
    expect(updates[1]).toMatchObject({
      id: "vr_2",
      externalId: "reg_bob",
      watchTimeSeconds: 600,
    });
  });

  it("derives rollups from API or per-registrant watches", () => {
    const attendance: BeehiivWebinarAttendance = {
      webinarId: "w_1",
      attendedCount: 12,
      peakConcurrent: 9,
      avgWatchTimeSeconds: 400,
    };
    expect(deriveSessionRollups(attendance, [], [])).toEqual({
      attendeeCount: 12,
      peakConcurrent: 9,
      avgWatchTime: 400,
    });

    const derived = deriveSessionRollups(
      {
        webinarId: "w_1",
        attendees: [
          { email: "a@x.com", attended: true, watchTimeSeconds: 100 },
          { email: "b@x.com", attended: true, watchTimeSeconds: 300 },
        ],
      },
      [
        { id: "vr_1", watchTimeSeconds: 100 },
        { id: "vr_2", watchTimeSeconds: 300 },
      ],
      [
        {
          id: "vr_1",
          email: "a@x.com",
          externalId: null,
          joinedAt: null,
          leftAt: null,
          watchTimeSeconds: null,
        },
        {
          id: "vr_2",
          email: "b@x.com",
          externalId: null,
          joinedAt: null,
          leftAt: null,
          watchTimeSeconds: null,
        },
      ],
    );
    expect(derived.attendeeCount).toBe(2);
    expect(derived.avgWatchTime).toBe(200);
  });
});

describe("syncBeehiivAttendanceForSession", () => {
  it("skips when not configured without throwing", async () => {
    const store = memoryStore([sampleTarget()]);
    const client = createBeehiivWebinarsClient({ env: {} });
    const result = await syncBeehiivAttendanceForSession(sampleTarget(), {
      client,
      store,
    });
    expect(result.skipped).toBe("not_configured");
    expect(store.registrationPatches).toHaveLength(0);
    expect(store.sessionPatches).toHaveLength(0);
  });

  it("skips not_supported attendance without network side effects on session", async () => {
    const store = memoryStore([sampleTarget()]);
    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      // default capabilities: get_attendance unsupported
    });
    const result = await syncBeehiivAttendanceForSession(sampleTarget(), {
      client,
      store,
    });
    expect(result.skipped).toBe("not_supported");
    expect(result.message).toMatch(/not/i);
    assertNoSecretLeak(result);
  });

  it("skips CANCELLED and missing externalId", async () => {
    const store = memoryStore([]);
    const client = createBeehiivWebinarsClient({ env: CONFIGURED_ENV });
    expect(
      (
        await syncBeehiivAttendanceForSession(
          sampleTarget({ status: "CANCELLED" }),
          { client, store },
        )
      ).skipped,
    ).toBe("cancelled");
    expect(
      (
        await syncBeehiivAttendanceForSession(
          sampleTarget({ externalId: null }),
          { client, store },
        )
      ).skipped,
    ).toBe("no_external_id");
  });

  it("applies attendance + recording + ENDED transition from mocked payloads", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).includes("/attendance")) {
        return jsonResponse(200, {
          data: {
            attended_count: 2,
            peak_concurrent: 2,
            avg_watch_time_seconds: 1650,
            status: "ended",
            recording_url: "https://example.com/replay/w_abc",
            attendees: [
              {
                registrant_id: "reg_ada",
                email: "ada@example.com",
                joined_at: "2026-07-23T18:00:00.000Z",
                left_at: "2026-07-23T18:40:00.000Z",
                watch_time_seconds: 2400,
              },
              {
                email: "bob@example.com",
                joined_at: "2026-07-23T18:10:00.000Z",
                watch_time_seconds: 900,
              },
            ],
          },
        });
      }
      // get_webinar
      return jsonResponse(200, {
        data: {
          id: "w_abc",
          name: "ATA Live",
          status: "ended",
          recording_url: "https://example.com/replay/w_abc",
        },
      });
    });

    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: {
        get_attendance: {
          ...BEEHIIV_WEBINARS_API_CAPABILITIES.get_attendance,
          supported: true,
        },
        get_webinar: {
          ...BEEHIIV_WEBINARS_API_CAPABILITIES.get_webinar,
          supported: true,
        },
      },
    });

    const store = memoryStore([sampleTarget()]);
    const result = await syncBeehiivAttendanceForSession(sampleTarget(), {
      client,
      store,
    });

    expect(result.skipped).toBeUndefined();
    expect(result.registrationUpdates).toBe(2);
    expect(result.sessionUpdated).toBe(true);
    expect(result.recordingUpdated).toBe(true);
    expect(result.statusTransition).toBe("ENDED");
    assertNoSecretLeak(result);

    expect(store.registrationPatches).toHaveLength(2);
    expect(store.sessionPatches).toHaveLength(1);
    expect(store.sessionPatches[0]?.data).toMatchObject({
      attendeeCount: 2,
      peakConcurrent: 2,
      avgWatchTime: 1650,
      recordingUrl: "https://example.com/replay/w_abc",
      status: "ENDED",
    });
  });

  it("allows SCHEDULED → LIVE when Beehiiv reports live", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).includes("/attendance")) {
        return jsonResponse(200, {
          data: {
            attended_count: 5,
            peak_concurrent: 4,
            status: "live",
            attendees: [],
          },
        });
      }
      return jsonResponse(200, {
        data: { id: "w_abc", name: "Live now", status: "live" },
      });
    });

    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: {
        get_attendance: {
          ...BEEHIIV_WEBINARS_API_CAPABILITIES.get_attendance,
          supported: true,
        },
        get_webinar: {
          ...BEEHIIV_WEBINARS_API_CAPABILITIES.get_webinar,
          supported: true,
        },
      },
    });

    const store = memoryStore([]);
    const result = await syncBeehiivAttendanceForSession(
      sampleTarget({ status: "SCHEDULED" }),
      { client, store, allowLiveStatus: true },
    );
    expect(result.statusTransition).toBe("LIVE");
    expect(store.sessionPatches[0]?.data).toMatchObject({
      status: "LIVE",
      attendeeCount: 5,
      peakConcurrent: 4,
    });
  });
});

describe("syncBeehiivAttendanceBatch", () => {
  it("aggregates multi-session results and tolerates API errors", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(503, {}));
    const client = createBeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: {
        get_attendance: {
          ...BEEHIIV_WEBINARS_API_CAPABILITIES.get_attendance,
          supported: true,
        },
      },
    }) as BeehiivWebinarsClient;

    const store = memoryStore([
      sampleTarget({ id: "vs_1" }),
      sampleTarget({ id: "vs_2", externalId: "w_2" }),
    ]);

    const batch = await syncBeehiivAttendanceBatch({ store, client });
    expect(batch.considered).toBe(2);
    expect(batch.errors).toBe(2);
    expect(batch.results.every((r) => r.skipped === "api_error")).toBe(true);
    assertNoSecretLeak(batch);
  });

  it("batch no-ops cleanly when attendance is not_supported", async () => {
    const store = memoryStore([sampleTarget()]);
    const client = createBeehiivWebinarsClient({ env: CONFIGURED_ENV });
    const batch = await syncBeehiivAttendanceBatch({ store, client });
    expect(batch.considered).toBe(1);
    expect(batch.skipped).toBe(1);
    expect(batch.synced).toBe(0);
    expect(batch.results[0]?.skipped).toBe("not_supported");
  });
});
