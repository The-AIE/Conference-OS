/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BEEHIIV_WEBINARS_API_CAPABILITIES,
  BeehiivWebinarsClient,
  type BeehiivWebinarsClientOptions,
  type BeehiivWebinarOperation,
} from "@/lib/esp/beehiiv-webinars";

const mocks = vi.hoisted(() => ({
  virtualRegistrationFindUnique: vi.fn(),
  virtualRegistrationFindFirst: vi.fn(),
  virtualRegistrationUpdate: vi.fn(),
  virtualRegistrationCreate: vi.fn(),
  virtualSessionFindUnique: vi.fn(),
  virtualSessionFindMany: vi.fn(),
  registrationFindUnique: vi.fn(),
  espSyncCreate: vi.fn(),
  isBeehiivWebinarsConfigured: vi.fn(),
  canSend: vi.fn(),
  inngestSend: vi.fn(),
  recordVirtualRegistrationActivity: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    virtualRegistration: {
      findUnique: mocks.virtualRegistrationFindUnique,
      findFirst: mocks.virtualRegistrationFindFirst,
      update: mocks.virtualRegistrationUpdate,
      create: mocks.virtualRegistrationCreate,
    },
    virtualSession: {
      findUnique: mocks.virtualSessionFindUnique,
      findMany: mocks.virtualSessionFindMany,
    },
    registration: {
      findUnique: mocks.registrationFindUnique,
    },
    espSync: {
      create: mocks.espSyncCreate,
    },
  },
}));

/** Prisma-shaped unique violation (@@unique virtualSessionId+email). */
function uniqueViolation() {
  const err = new Error("Unique constraint failed") as Error & {
    code: string;
  };
  err.code = "P2002";
  return err;
}

vi.mock("@/lib/esp/beehiiv-webinars", async () => {
  const actual = await vi.importActual<
    // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
    typeof import("@/lib/esp/beehiiv-webinars")
  >("@/lib/esp/beehiiv-webinars");
  return {
    ...actual,
    isBeehiivWebinarsConfigured: mocks.isBeehiivWebinarsConfigured,
  };
});

vi.mock("@/lib/comm-preferences", () => ({
  canSend: mocks.canSend,
}));

vi.mock("@/lib/activity-write-server", () => ({
  recordVirtualRegistrationActivity: mocks.recordVirtualRegistrationActivity,
}));

vi.mock("@/inngest/client", () => ({
  inngest: {
    send: mocks.inngestSend,
  },
}));

import {
  autoEnrollVirtualRegistrationsForRegistration,
  pullBeehiivRegistrantsForSession,
  pushVirtualRegistrationToBeehiiv,
} from "@/lib/esp/webinar-registrant-sync";
import {
  enqueueBeehiivRegistrantPush,
  onRegistrationConfirmedForWebinarSync,
} from "@/lib/esp/webinar-registrant-dispatch";

const CONFIGURED_ENV = {
  BEEHIIV_API_KEY: "bh_test_key",
  BEEHIIV_PUBLICATION_ID: "pub_test",
};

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

const baseVr = {
  id: "vr_1",
  email: "Ada@Example.com",
  firstName: "Ada",
  lastName: "Lovelace",
  organization: "Analytical Engines",
  externalId: null as string | null,
  espSynced: false,
  virtualSession: {
    id: "vs_1",
    provider: "BEEHIIV" as const,
    externalId: "webinar_abc",
    session: { eventId: "evt_1" },
  },
};

describe("pushVirtualRegistrationToBeehiiv", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isBeehiivWebinarsConfigured.mockReturnValue(true);
    mocks.canSend.mockResolvedValue(true);
    mocks.espSyncCreate.mockResolvedValue({});
    mocks.virtualRegistrationUpdate.mockResolvedValue({});
    mocks.recordVirtualRegistrationActivity.mockResolvedValue({
      ok: true,
      id: "act_1",
      created: true,
    });
  });

  it("skips non-Beehiiv sessions", async () => {
    mocks.virtualRegistrationFindUnique.mockResolvedValue({
      ...baseVr,
      virtualSession: {
        ...baseVr.virtualSession,
        provider: "ZOOM",
      },
    });

    const result = await pushVirtualRegistrationToBeehiiv("vr_1");
    expect(result).toMatchObject({
      status: "skipped",
      reason: "not_beehiiv",
    });
  });

  it("skips when VirtualSession.externalId is missing", async () => {
    mocks.virtualRegistrationFindUnique.mockResolvedValue({
      ...baseVr,
      virtualSession: {
        ...baseVr.virtualSession,
        externalId: null,
      },
    });

    const result = await pushVirtualRegistrationToBeehiiv("vr_1");
    expect(result).toMatchObject({
      status: "skipped",
      reason: "missing_external_id",
    });
    expect(mocks.espSyncCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "SKIPPED",
          recordType: "VIRTUAL_REGISTRATION",
        }),
      }),
    );
  });

  it("skips push when email/event_updates is opted out", async () => {
    mocks.virtualRegistrationFindUnique.mockResolvedValue(baseVr);
    mocks.canSend.mockResolvedValue(false);

    const result = await pushVirtualRegistrationToBeehiiv("vr_1", {
      canSendFn: async () => false,
    });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "consent_opted_out",
    });
  });

  it("returns alreadySynced when espSynced + externalId set", async () => {
    mocks.virtualRegistrationFindUnique.mockResolvedValue({
      ...baseVr,
      externalId: "reg_beehiiv_1",
      espSynced: true,
    });

    const result = await pushVirtualRegistrationToBeehiiv("vr_1");
    expect(result).toMatchObject({
      status: "ok",
      alreadySynced: true,
      beehiivRegistrantId: "reg_beehiiv_1",
    });
  });

  it("pushes via mocked Beehiiv client and marks espSynced", async () => {
    mocks.virtualRegistrationFindUnique.mockResolvedValue(baseVr);

    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: {
          id: "reg_beehiiv_9",
          email: "ada@example.com",
          first_name: "Ada",
          last_name: "Lovelace",
        },
      }),
    );

    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("add_registrant"),
    });

    const result = await pushVirtualRegistrationToBeehiiv("vr_1", {
      client,
      canSendFn: async () => true,
    });

    expect(result).toMatchObject({
      status: "ok",
      beehiivRegistrantId: "reg_beehiiv_9",
    });
    expect(mocks.virtualRegistrationUpdate).toHaveBeenCalledWith({
      where: { id: "vr_1" },
      data: { externalId: "reg_beehiiv_9", espSynced: true },
    });
    expect(mocks.espSyncCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "SUCCESS",
          direction: "OUTBOUND",
          espContactId: "reg_beehiiv_9",
        }),
      }),
    );
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(mocks.recordVirtualRegistrationActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "evt_1",
        action: "updated",
        virtualRegistrationId: "vr_1",
        virtualSessionId: "vs_1",
        beehiivSyncStatus: "SUCCESS",
        espSynced: true,
        externalId: "reg_beehiiv_9",
        updateKind: "esp_success",
      }),
    );
  });

  it("records FAILED EspSync and returns failed on Beehiiv error", async () => {
    mocks.virtualRegistrationFindUnique.mockResolvedValue(baseVr);

    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(500, {}));
    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("add_registrant"),
    });

    const result = await pushVirtualRegistrationToBeehiiv("vr_1", {
      client,
      canSendFn: async () => true,
    });

    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.reason).toBe("error");
    }
    expect(mocks.espSyncCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    expect(mocks.virtualRegistrationUpdate).not.toHaveBeenCalled();
    // #788: failure is feed-visible, not EspSync-only.
    expect(mocks.recordVirtualRegistrationActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "evt_1",
        action: "updated",
        virtualRegistrationId: "vr_1",
        beehiivSyncStatus: "FAILED",
        espSynced: false,
        updateKind: "esp_failed",
      }),
    );
  });

  it("still returns failed when activity write returns ok:false (fail-soft)", async () => {
    mocks.virtualRegistrationFindUnique.mockResolvedValue(baseVr);
    // Production recordActivity never throws; ok:false must not break the push result.
    mocks.recordVirtualRegistrationActivity.mockResolvedValueOnce({
      ok: false,
      error: "activity boom",
    });

    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(500, {}));
    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("add_registrant"),
    });

    const result = await pushVirtualRegistrationToBeehiiv("vr_1", {
      client,
      canSendFn: async () => true,
    });
    expect(result.status).toBe("failed");
    expect(mocks.virtualRegistrationUpdate).not.toHaveBeenCalled();
    expect(mocks.recordVirtualRegistrationActivity).toHaveBeenCalled();
  });

  it("returns not_supported without network when capability is off", async () => {
    mocks.virtualRegistrationFindUnique.mockResolvedValue(baseVr);

    const fetchImpl = vi.fn();
    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      // default capabilities: all unsupported
    });

    const result = await pushVirtualRegistrationToBeehiiv("vr_1", {
      client,
      canSendFn: async () => true,
    });

    expect(result).toMatchObject({
      status: "failed",
      reason: "not_supported",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("crash after Beehiiv addRegistrant before espSynced persist: resume retries same webinarId+email", async () => {
    // One mutable row; findUnique always reflects current state (not two canned mocks).
    let row = {
      ...baseVr,
      espSynced: false,
      externalId: null as string | null,
    };
    mocks.virtualRegistrationFindUnique.mockImplementation(async () => ({
      ...row,
    }));

    let updateCalls = 0;
    mocks.virtualRegistrationUpdate.mockImplementation(
      async (args: { data: { externalId?: string; espSynced?: boolean } }) => {
        updateCalls += 1;
        if (updateCalls === 1) {
          // Simulated crash: Beehiiv HTTP already succeeded; DB write does not land.
          throw new Error("simulated crash after Beehiiv addRegistrant");
        }
        row = { ...row, ...args.data };
        return row;
      },
    );

    // Same successful Beehiiv body on every HTTP call (upsert-by-email on Beehiiv's side
    // is an external guarantee this test does not observe).
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, { id: "beehiiv_reg_1" }),
    );
    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("add_registrant"),
    });

    await expect(
      pushVirtualRegistrationToBeehiiv("vr_1", {
        client,
        canSendFn: async () => true,
      }),
    ).rejects.toThrow("simulated crash after Beehiiv addRegistrant");

    expect(row.espSynced).toBe(false);
    expect(row.externalId).toBeNull();
    expect(mocks.espSyncCreate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SUCCESS" }),
      }),
    );
    expect(mocks.recordVirtualRegistrationActivity).not.toHaveBeenCalledWith(
      expect.objectContaining({ espSynced: true }),
    );

    const resumed = await pushVirtualRegistrationToBeehiiv("vr_1", {
      client,
      canSendFn: async () => true,
    });

    expect(resumed).toMatchObject({
      status: "ok",
      beehiivRegistrantId: "beehiiv_reg_1",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(row.espSynced).toBe(true);
    expect(row.externalId).toBe("beehiiv_reg_1");

    for (const call of fetchImpl.mock.calls) {
      const url = String(call[0]);
      const init = call[1] as { body?: string } | undefined;
      const payload = JSON.parse(String(init?.body ?? "{}")) as {
        email?: string;
      };
      expect(url).toContain("/webinars/webinar_abc/");
      expect(payload.email).toBe("ada@example.com");
    }
  });
});

describe("pullBeehiivRegistrantsForSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isBeehiivWebinarsConfigured.mockReturnValue(true);
    mocks.espSyncCreate.mockResolvedValue({});
    mocks.recordVirtualRegistrationActivity.mockResolvedValue({
      ok: true,
      id: "act_1",
      created: true,
    });
  });

  it("creates missing VirtualRegistration rows from Beehiiv list", async () => {
    mocks.virtualSessionFindUnique.mockResolvedValue({
      id: "vs_1",
      provider: "BEEHIIV",
      externalId: "webinar_abc",
      session: { eventId: "evt_1" },
    });
    // #578: findUnique on composite unique; miss then create.
    mocks.virtualRegistrationFindUnique.mockResolvedValue(null);
    mocks.virtualRegistrationCreate.mockResolvedValue({
      id: "vr_new",
      firstName: "New",
      lastName: "Person",
      email: "new@example.com",
      externalId: "reg_1",
      espSynced: true,
    });

    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: [
          {
            id: "reg_1",
            email: "new@example.com",
            first_name: "New",
            last_name: "Person",
          },
        ],
      }),
    );

    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("list_registrants"),
    });

    const result = await pullBeehiivRegistrantsForSession("vs_1", { client });
    expect(result).toMatchObject({
      status: "ok",
      listed: 1,
      created: 1,
      updated: 0,
    });
    expect(mocks.virtualRegistrationFindUnique).toHaveBeenCalledWith({
      where: {
        virtualSessionId_email: {
          virtualSessionId: "vs_1",
          email: "new@example.com",
        },
      },
    });
    expect(mocks.virtualRegistrationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        virtualSessionId: "vs_1",
        email: "new@example.com",
        firstName: "New",
        lastName: "Person",
        externalId: "reg_1",
        espSynced: true,
      }),
      select: expect.any(Object),
    });
    expect(mocks.recordVirtualRegistrationActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "evt_1",
        action: "created",
        source: "beehiiv_pull",
        virtualRegistrationId: "vr_new",
        virtualSessionId: "vs_1",
        beehiivSyncStatus: "SUCCESS",
        espSynced: true,
      }),
    );
  });

  it("fill-empty only: does not overwrite COS-owned names", async () => {
    mocks.virtualSessionFindUnique.mockResolvedValue({
      id: "vs_1",
      provider: "BEEHIIV",
      externalId: "webinar_abc",
      session: { eventId: "evt_1" },
    });
    mocks.virtualRegistrationFindUnique.mockResolvedValue({
      id: "vr_1",
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      organization: "COS Org",
      externalId: null,
      espSynced: false,
    });
    mocks.virtualRegistrationUpdate.mockResolvedValue({
      id: "vr_1",
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      externalId: "reg_bee",
      espSynced: true,
    });

    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: [
          {
            id: "reg_bee",
            email: "ada@example.com",
            first_name: "BeehiivFirst",
            last_name: "BeehiivLast",
          },
        ],
      }),
    );

    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("list_registrants"),
    });

    const result = await pullBeehiivRegistrantsForSession("vs_1", { client });
    expect(result.status).toBe("ok");
    expect(result.updated).toBe(1);
    expect(mocks.virtualRegistrationUpdate).toHaveBeenCalledWith({
      where: { id: "vr_1" },
      data: expect.objectContaining({
        firstName: "Ada",
        lastName: "Lovelace",
        externalId: "reg_bee",
        espSynced: true,
      }),
      select: expect.any(Object),
    });
    expect(mocks.recordVirtualRegistrationActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "evt_1",
        action: "updated",
        source: "beehiiv_pull",
        virtualRegistrationId: "vr_1",
        updateKind: "beehiiv_pull",
      }),
    );
  });

  it("second writer on create recovers via P2002 and fill-empty updates", async () => {
    mocks.virtualSessionFindUnique.mockResolvedValue({
      id: "vs_1",
      provider: "BEEHIIV",
      externalId: "webinar_abc",
      session: { eventId: "evt_1" },
    });
    // First findUnique: miss. Create throws unique. Second findUnique: winner.
    mocks.virtualRegistrationFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "vr_winner",
        email: "race@example.com",
        firstName: "Ada",
        lastName: "Lovelace",
        organization: null,
        externalId: null,
        espSynced: false,
      });
    mocks.virtualRegistrationCreate.mockRejectedValue(uniqueViolation());
    mocks.virtualRegistrationUpdate.mockResolvedValue({
      id: "vr_winner",
      firstName: "Ada",
      lastName: "Lovelace",
      email: "race@example.com",
      externalId: "reg_race",
      espSynced: true,
    });

    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: [
          {
            id: "reg_race",
            email: "race@example.com",
            first_name: "Bee",
            last_name: "Hive",
          },
        ],
      }),
    );

    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("list_registrants"),
    });

    const result = await pullBeehiivRegistrantsForSession("vs_1", { client });
    expect(result).toMatchObject({
      status: "ok",
      listed: 1,
      created: 0,
      updated: 1,
    });
    expect(mocks.virtualRegistrationCreate).toHaveBeenCalled();
    expect(mocks.virtualRegistrationUpdate).toHaveBeenCalledWith({
      where: { id: "vr_winner" },
      data: expect.objectContaining({
        firstName: "Ada",
        lastName: "Lovelace",
        externalId: "reg_race",
        espSynced: true,
      }),
      select: expect.any(Object),
    });
  });

  it("skips non-Beehiiv sessions without calling the network", async () => {
    mocks.virtualSessionFindUnique.mockResolvedValue({
      id: "vs_1",
      provider: "ZOOM",
      externalId: "z_1",
      session: { eventId: "evt_1" },
    });
    const fetchImpl = vi.fn();
    const client = new BeehiivWebinarsClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("list_registrants"),
    });

    const result = await pullBeehiivRegistrantsForSession("vs_1", { client });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "not_beehiiv",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("autoEnrollVirtualRegistrationsForRegistration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recordVirtualRegistrationActivity.mockResolvedValue({
      ok: true,
      id: "act_1",
      created: true,
    });
  });

  it("skips non-virtual tickets with no linked VR rows", async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      id: "reg_1",
      status: "CONFIRMED",
      email: "a@example.com",
      firstName: "A",
      lastName: "B",
      organization: null,
      eventId: "evt_1",
      ticketType: { isVirtual: false },
      virtualRegistrations: [],
    });

    const result = await autoEnrollVirtualRegistrationsForRegistration("reg_1");
    expect(result).toMatchObject({
      skippedReason: "not_virtual_ticket",
      created: 0,
    });
    expect(mocks.virtualSessionFindMany).not.toHaveBeenCalled();
  });

  it("creates VR rows for BEEHIIV sessions when ticket is virtual", async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      id: "reg_1",
      status: "CONFIRMED",
      email: "Ada@Example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      organization: null,
      eventId: "evt_1",
      ticketType: { isVirtual: true },
      virtualRegistrations: [],
    });
    mocks.virtualSessionFindMany.mockResolvedValue([
      { id: "vs_1", externalId: "w_1" },
      { id: "vs_2", externalId: null },
    ]);
    mocks.virtualRegistrationFindUnique.mockResolvedValue(null);
    mocks.virtualRegistrationCreate.mockResolvedValue({ id: "vr_new" });

    const result = await autoEnrollVirtualRegistrationsForRegistration("reg_1");
    expect(result.created).toBe(1);
    expect(result.virtualRegistrationIds).toEqual(["vr_new"]);
    expect(mocks.virtualRegistrationFindUnique).toHaveBeenCalledWith({
      where: {
        virtualSessionId_email: {
          virtualSessionId: "vs_1",
          email: "ada@example.com",
        },
      },
      select: { id: true, registrationId: true },
    });
    expect(mocks.virtualRegistrationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        virtualSessionId: "vs_1",
        registrationId: "reg_1",
        email: "ada@example.com",
        espSynced: false,
      }),
      select: { id: true },
    });
    expect(mocks.recordVirtualRegistrationActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "evt_1",
        action: "created",
        source: "native",
        virtualRegistrationId: "vr_new",
        virtualSessionId: "vs_1",
        beehiivSyncStatus: "PENDING",
        espSynced: false,
      }),
    );
  });

  it("second writer on auto-enroll recovers via P2002 and links registrationId", async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      id: "reg_1",
      status: "CONFIRMED",
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      organization: null,
      eventId: "evt_1",
      ticketType: { isVirtual: true },
      virtualRegistrations: [],
    });
    mocks.virtualSessionFindMany.mockResolvedValue([
      { id: "vs_1", externalId: "w_1" },
    ]);
    // Miss, then after P2002 the winner row (from Beehiiv reconcile) has no registrationId.
    mocks.virtualRegistrationFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "vr_winner", registrationId: null });
    mocks.virtualRegistrationCreate.mockRejectedValue(uniqueViolation());
    mocks.virtualRegistrationUpdate.mockResolvedValue({});

    const result = await autoEnrollVirtualRegistrationsForRegistration("reg_1");
    expect(result.created).toBe(0);
    expect(result.existing).toBe(1);
    expect(result.virtualRegistrationIds).toEqual(["vr_winner"]);
    expect(mocks.virtualRegistrationUpdate).toHaveBeenCalledWith({
      where: { id: "vr_winner" },
      data: { registrationId: "reg_1" },
    });
    expect(mocks.recordVirtualRegistrationActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "evt_1",
        action: "updated",
        source: "native",
        virtualRegistrationId: "vr_winner",
        updateKind: "link_registration",
      }),
    );
  });

  it("treats already-present VR as existing without create", async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      id: "reg_1",
      status: "CONFIRMED",
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      organization: null,
      eventId: "evt_1",
      ticketType: { isVirtual: true },
      virtualRegistrations: [],
    });
    mocks.virtualSessionFindMany.mockResolvedValue([
      { id: "vs_1", externalId: "w_1" },
    ]);
    mocks.virtualRegistrationFindUnique.mockResolvedValue({
      id: "vr_existing",
      registrationId: "reg_1",
    });

    const result = await autoEnrollVirtualRegistrationsForRegistration("reg_1");
    expect(result.created).toBe(0);
    expect(result.existing).toBe(1);
    expect(result.virtualRegistrationIds).toEqual(["vr_existing"]);
    expect(mocks.virtualRegistrationCreate).not.toHaveBeenCalled();
  });
});

describe("dispatch helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.inngestSend.mockResolvedValue({ ids: ["evt"] });
  });

  it("enqueueBeehiivRegistrantPush sends Inngest event and never throws", async () => {
    await expect(enqueueBeehiivRegistrantPush("vr_1")).resolves.toBe(true);
    expect(mocks.inngestSend).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "virtual-registration/beehiiv.push",
        data: { virtualRegistrationId: "vr_1" },
      }),
    );

    mocks.inngestSend.mockRejectedValueOnce(new Error("inngest down"));
    await expect(enqueueBeehiivRegistrantPush("vr_1")).resolves.toBe(false);
  });

  it("onRegistrationConfirmedForWebinarSync auto-enrolls and enqueues", async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      id: "reg_1",
      status: "CONFIRMED",
      email: "a@example.com",
      firstName: "A",
      lastName: "B",
      organization: null,
      eventId: "evt_1",
      ticketType: { isVirtual: true },
      virtualRegistrations: [],
    });
    mocks.virtualSessionFindMany.mockResolvedValue([
      { id: "vs_1", externalId: "w_1" },
    ]);
    mocks.virtualRegistrationFindUnique.mockResolvedValue(null);
    mocks.virtualRegistrationCreate.mockResolvedValue({ id: "vr_new" });

    const result = await onRegistrationConfirmedForWebinarSync("reg_1");
    expect(result.enqueued).toBe(1);
    expect(result.virtualRegistrationIds).toEqual(["vr_new"]);
    expect(mocks.inngestSend).toHaveBeenCalled();
  });
});
