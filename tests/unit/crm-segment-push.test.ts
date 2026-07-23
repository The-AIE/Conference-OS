/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CrmAdapter,
  CrmPushResult,
  CrmRecordPayload,
} from "@/lib/crm/adapter";

const mocks = vi.hoisted(() => ({
  crmSyncFindFirst: vi.fn(),
  crmSyncCreate: vi.fn(),
  registrationFindUnique: vi.fn(),
  registrationFindMany: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  eventFindUnique: vi.fn(),
  savedSegmentFindFirst: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    crmSync: {
      findFirst: mocks.crmSyncFindFirst,
      create: mocks.crmSyncCreate,
    },
    registration: {
      findUnique: mocks.registrationFindUnique,
      findMany: mocks.registrationFindMany,
    },
    eventIntegration: {
      findUnique: mocks.eventIntegrationFindUnique,
    },
    event: {
      findUnique: mocks.eventFindUnique,
    },
    savedSegment: {
      findFirst: mocks.savedSegmentFindFirst,
    },
  },
}));

import { pushSavedSegmentToCrm } from "@/lib/crm/sync";

function makeFakeAdapter(options?: {
  configured?: boolean;
  provider?: string;
  onPush?: (record: CrmRecordPayload) => Promise<CrmPushResult> | CrmPushResult;
}): CrmAdapter & { pushes: CrmRecordPayload[] } {
  const pushes: CrmRecordPayload[] = [];
  const configured = options?.configured !== false;
  return {
    provider: options?.provider ?? "fake-crm",
    pushes,
    isConfigured() {
      return configured;
    },
    async push(record) {
      pushes.push(record);
      if (options?.onPush) {
        return options.onPush(record);
      }
      return { success: true, crmRecordId: `crm_${record.recordId}` };
    },
    async pull() {
      return { success: true, records: [] };
    },
    async testConnection() {
      return { ok: configured };
    },
  };
}

const confirmedSegmentDef = {
  op: "and" as const,
  conditions: [{ field: "status" as const, op: "eq" as const, value: "CONFIRMED" }],
};

describe("pushSavedSegmentToCrm (#476)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.crmSyncFindFirst.mockResolvedValue(null);
    mocks.crmSyncCreate.mockResolvedValue({ id: "sync_row" });
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      enabled: true,
      config: { boardId: "board_reg" },
    });
  });

  it("happy path: pushes membership through a fake adapter and writes CrmSync SUCCESS", async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: "evt_a", slug: "event-a" });
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "seg_1",
      name: "Confirmed attendees",
      definition: confirmedSegmentDef,
      eventId: "evt_a",
    });
    mocks.registrationFindMany.mockResolvedValue([
      { id: "reg_1", eventId: "evt_a" },
      { id: "reg_2", eventId: "evt_a" },
    ]);

    const adapter = makeFakeAdapter();

    // pushRegistrationToCrm loads full registration rows
    mocks.registrationFindUnique
      .mockResolvedValueOnce({
        id: "reg_1",
        email: "a@example.com",
        firstName: "Ada",
        lastName: "Lovelace",
        organization: null,
        jobTitle: null,
        eventId: "evt_a",
        event: { id: "evt_a", slug: "event-a", name: "Event A" },
        ticketType: { name: "General" },
      })
      .mockResolvedValueOnce({
        id: "reg_2",
        email: "b@example.com",
        firstName: "Grace",
        lastName: "Hopper",
        organization: "Navy",
        jobTitle: "Admiral",
        eventId: "evt_a",
        event: { id: "evt_a", slug: "event-a", name: "Event A" },
        ticketType: { name: "VIP" },
      });

    const outcome = await pushSavedSegmentToCrm("event-a", "seg_1", {
      adapter,
      provider: "fake-crm",
    });

    expect(outcome.success).toBe(true);
    expect(outcome.segmentName).toBe("Confirmed attendees");
    expect(outcome.membershipCount).toBe(2);
    expect(outcome.result).toMatchObject({
      total: 2,
      synced: 2,
      failed: 0,
      skipped: 0,
    });
    expect(adapter.pushes).toHaveLength(2);
    expect(adapter.pushes.map((p) => p.recordId)).toEqual(["reg_1", "reg_2"]);
    expect(adapter.pushes.every((p) => p.eventId === "evt_a")).toBe(true);

    // Membership query must be event-scoped via buildSegmentRegistrationWhere
    expect(mocks.registrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([{ eventId: "evt_a" }]),
        }),
      }),
    );

    expect(mocks.crmSyncCreate).toHaveBeenCalledTimes(2);
    expect(mocks.crmSyncCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: "evt_a",
        provider: "fake-crm",
        direction: "push",
        recordType: "registration",
        recordId: "reg_1",
        status: "SUCCESS",
        crmRecordId: "crm_reg_1",
      }),
    });

    // Segment lookup is event-scoped
    expect(mocks.savedSegmentFindFirst).toHaveBeenCalledWith({
      where: { id: "seg_1", eventId: "evt_a" },
      select: expect.any(Object),
    });
  });

  it("empty segment: succeeds with zero membership and no adapter pushes", async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: "evt_a", slug: "event-a" });
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "seg_empty",
      name: "Nobody",
      definition: confirmedSegmentDef,
      eventId: "evt_a",
    });
    mocks.registrationFindMany.mockResolvedValue([]);

    const adapter = makeFakeAdapter();
    const outcome = await pushSavedSegmentToCrm("event-a", "seg_empty", {
      adapter,
    });

    expect(outcome).toMatchObject({
      success: true,
      membershipCount: 0,
      segmentName: "Nobody",
      result: { total: 0, synced: 0, failed: 0, skipped: 0, errors: [] },
    });
    expect(adapter.pushes).toHaveLength(0);
    expect(mocks.crmSyncCreate).not.toHaveBeenCalled();
    expect(mocks.registrationFindUnique).not.toHaveBeenCalled();
  });

  it("provider error path: per-record failures write FAILED CrmSync and surface errors", async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: "evt_a", slug: "event-a" });
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "seg_1",
      name: "Confirmed",
      definition: confirmedSegmentDef,
      eventId: "evt_a",
    });
    mocks.registrationFindMany.mockResolvedValue([
      { id: "reg_ok", eventId: "evt_a" },
      { id: "reg_fail", eventId: "evt_a" },
    ]);

    mocks.registrationFindUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        email: `${where.id}@example.com`,
        firstName: "Test",
        lastName: where.id,
        organization: null,
        jobTitle: null,
        eventId: "evt_a",
        event: { id: "evt_a", slug: "event-a", name: "Event A" },
        ticketType: { name: "General" },
      }),
    );

    const adapter = makeFakeAdapter({
      onPush: (record) => {
        if (record.recordId === "reg_fail") {
          return {
            success: false,
            error: "CRM rejected item (rate limit)",
          };
        }
        return { success: true, crmRecordId: `crm_${record.recordId}` };
      },
    });

    const outcome = await pushSavedSegmentToCrm("event-a", "seg_1", {
      adapter,
    });

    // Top-level still success so partial progress is visible, not silent.
    expect(outcome.success).toBe(true);
    expect(outcome.result).toMatchObject({
      total: 2,
      synced: 1,
      failed: 1,
    });
    expect(outcome.result?.errors).toEqual([
      {
        recordId: "reg_fail",
        recordType: "registration",
        error: "CRM rejected item (rate limit)",
      },
    ]);

    expect(mocks.crmSyncCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        recordId: "reg_fail",
        status: "FAILED",
        errorMessage: "CRM rejected item (rate limit)",
      }),
    });
    expect(mocks.crmSyncCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        recordId: "reg_ok",
        status: "SUCCESS",
      }),
    });
  });

  it("provider unconfigured → clear organizer error, no CrmSync pollution", async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: "evt_a", slug: "event-a" });
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "seg_1",
      name: "Confirmed",
      definition: confirmedSegmentDef,
      eventId: "evt_a",
    });

    const adapter = makeFakeAdapter({ configured: false });
    const outcome = await pushSavedSegmentToCrm("event-a", "seg_1", {
      adapter,
    });

    expect(outcome.success).toBe(false);
    expect(outcome.error).toMatch(/not configured|missing API token/i);
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.crmSyncCreate).not.toHaveBeenCalled();
  });

  it("event isolation: segment from another event is not found", async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: "evt_a", slug: "event-a" });
    // findFirst with eventId scope returns null when segment is for evt_b
    mocks.savedSegmentFindFirst.mockResolvedValue(null);

    const adapter = makeFakeAdapter();
    const outcome = await pushSavedSegmentToCrm("event-a", "seg_other_event", {
      adapter,
    });

    expect(outcome.success).toBe(false);
    expect(outcome.error).toMatch(/not found for this event/i);
    expect(mocks.savedSegmentFindFirst).toHaveBeenCalledWith({
      where: { id: "seg_other_event", eventId: "evt_a" },
      select: expect.any(Object),
    });
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(adapter.pushes).toHaveLength(0);
  });

  it("event isolation: drops any registration rows that escape event scope", async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: "evt_a", slug: "event-a" });
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "seg_1",
      name: "Confirmed",
      definition: confirmedSegmentDef,
      eventId: "evt_a",
    });
    // Simulate a buggy query leaking a foreign registration — filter drops it.
    mocks.registrationFindMany.mockResolvedValue([
      { id: "reg_a", eventId: "evt_a" },
      { id: "reg_leak", eventId: "evt_b" },
    ]);
    mocks.registrationFindUnique.mockResolvedValue({
      id: "reg_a",
      email: "a@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      organization: null,
      jobTitle: null,
      eventId: "evt_a",
      event: { id: "evt_a", slug: "event-a", name: "Event A" },
      ticketType: { name: "General" },
    });

    const adapter = makeFakeAdapter();
    const outcome = await pushSavedSegmentToCrm("event-a", "seg_1", {
      adapter,
    });

    expect(outcome.success).toBe(true);
    expect(outcome.membershipCount).toBe(1);
    expect(outcome.result?.total).toBe(1);
    expect(adapter.pushes).toHaveLength(1);
    expect(adapter.pushes[0]?.recordId).toBe("reg_a");
  });

  it("Monday disabled for event → clear organizer error (not a 500)", async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: "evt_a", slug: "event-a" });
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "seg_1",
      name: "Confirmed",
      definition: confirmedSegmentDef,
      eventId: "evt_a",
    });
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      enabled: false,
      config: { boardId: "board_reg" },
    });

    // No injected adapter — production Monday path
    const outcome = await pushSavedSegmentToCrm("event-a", "seg_1", {
      provider: "monday",
    });

    expect(outcome.success).toBe(false);
    expect(outcome.error).toMatch(/disabled for this event/i);
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
  });
});
