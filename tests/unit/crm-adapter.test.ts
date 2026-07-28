/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  crmSyncFindFirst: vi.fn(),
  crmSyncCreate: vi.fn(),
  registrationFindUnique: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindMany: vi.fn(),
  eventSponsorFindMany: vi.fn(),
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
    eventSponsor: {
      findUnique: mocks.eventSponsorFindUnique,
      findMany: mocks.eventSponsorFindMany,
    },
    eventIntegration: {
      findUnique: mocks.eventIntegrationFindUnique,
    },
    event: {
      findUnique: mocks.eventFindUnique,
    },
  },
}));

import {
  createMondayAdapter,
  getCrmAdapter,
  isMondayConfigured,
  MondayAdapter,
  type CrmAdapter,
} from "@/lib/crm/adapter";
import {
  pushRegistrationToCrm,
  pushSponsorToCrm,
} from "@/lib/crm/sync";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("CrmAdapter interface + MondayAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.MONDAY_API_TOKEN;
    delete process.env.MONDAY_BOARD_ID;
  });

  it("exposes a stable CrmAdapter shape used by sync callers", async () => {
    const adapter = createMondayAdapter({ apiToken: null });
    const contract: CrmAdapter = adapter;
    expect(contract.provider).toBe("monday");
    expect(typeof contract.isConfigured).toBe("function");
    expect(typeof contract.push).toBe("function");
    expect(typeof contract.pull).toBe("function");
    expect(typeof contract.testConnection).toBe("function");
    expect(await getCrmAdapter("hubspot")).toBeNull();
    expect(await getCrmAdapter("salesforce")).toBeNull();
    expect(await getCrmAdapter("unknown")).toBeNull();
    // Twenty resolves to an (possibly unconfigured) adapter instance.
    const twenty = await getCrmAdapter("twenty");
    expect(twenty).not.toBeNull();
    expect(twenty?.provider).toBe("twenty");
    expect(twenty?.isConfigured()).toBe(false);
  });

  it("is a graceful no-op when MONDAY_API_TOKEN is unset (never throws)", async () => {
    expect(isMondayConfigured({})).toBe(false);
    expect(isMondayConfigured({ MONDAY_API_TOKEN: "  " })).toBe(false);
    expect(
      isMondayConfigured({ MONDAY_API_TOKEN: "replace-me" }),
    ).toBe(false);

    const adapter = new MondayAdapter({ apiToken: null });
    expect(adapter.isConfigured()).toBe(false);

    const push = await adapter.push({
      eventId: "evt_1",
      recordType: "registration",
      recordId: "reg_1",
      name: "Ada Lovelace",
      boardId: "board_1",
    });
    expect(push.success).toBe(false);
    expect(push.skipped).toBe(true);
    expect(push.error).toMatch(/not configured/i);

    const pull = await adapter.pull({ boardId: "board_1" });
    expect(pull.success).toBe(false);
    expect(pull.error).toMatch(/not configured/i);

    const test = await adapter.testConnection();
    expect(test.ok).toBe(false);
    expect(test.error).toMatch(/not configured/i);
  });

  it("push creates a Monday item and sync writes CrmSync SUCCESS (idempotent)", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        data: { create_item: { id: "item_999" } },
      }),
    );

    const adapter = new MondayAdapter({
      apiToken: "monday_live_test_token",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(adapter.isConfigured()).toBe(true);

    const first = await adapter.push({
      eventId: "evt_1",
      recordType: "registration",
      recordId: "reg_1",
      name: "Ada Lovelace",
      email: "ada@example.com",
      boardId: "111",
      fields: { organization: "Analytical Engines" },
    });
    expect(first).toEqual({ success: true, crmRecordId: "item_999" });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const firstCall = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    const init = firstCall[1];
    expect(init.headers).toMatchObject({
      Authorization: "monday_live_test_token",
    });
    const body = JSON.parse(String(init.body)) as {
      variables: { boardId: string; itemName: string };
    };
    expect(body.variables.boardId).toBe("111");
    expect(body.variables.itemName).toBe("Ada Lovelace");
    // Token must never appear in GraphQL variables
    expect(JSON.stringify(body.variables)).not.toContain("monday_live_test_token");

    // --- sync layer: write CrmSync + idempotency ---
    mocks.registrationFindUnique.mockResolvedValue({
      id: "reg_1",
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      organization: "Analytical Engines",
      jobTitle: "Mathematician",
      eventId: "evt_1",
      event: { id: "evt_1", slug: "demo", name: "Demo Event" },
      ticketType: { name: "General" },
    });
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      enabled: true,
      config: { boardId: "111" },
    });

    // First push: no prior SUCCESS
    mocks.crmSyncFindFirst.mockResolvedValueOnce(null);
    mocks.crmSyncCreate.mockResolvedValueOnce({ id: "sync_1" });

    // Stub getCrmAdapter path by setting env + real fetch mock via MondayAdapter
    process.env.MONDAY_API_TOKEN = "monday_live_test_token";
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as unknown as typeof fetch;

    try {
      const syncResult = await pushRegistrationToCrm("reg_1", "monday");
      expect(syncResult.success).toBe(true);
      expect(syncResult.crmRecordId).toBe("item_999");
      expect(syncResult.skipped).toBeUndefined();
      expect(mocks.crmSyncCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          eventId: "evt_1",
          provider: "monday",
          direction: "push",
          recordType: "registration",
          recordId: "reg_1",
          crmRecordId: "item_999",
          status: "SUCCESS",
        }),
      });

      // Second push: existing SUCCESS → idempotent skip, no new create_item/CrmSync
      fetchImpl.mockClear();
      mocks.crmSyncCreate.mockClear();
      mocks.crmSyncFindFirst.mockResolvedValueOnce({
        id: "sync_1",
        crmRecordId: "item_999",
      });

      const again = await pushRegistrationToCrm("reg_1", "monday");
      expect(again).toMatchObject({
        success: true,
        skipped: true,
        crmRecordId: "item_999",
      });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(mocks.crmSyncCreate).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
      delete process.env.MONDAY_API_TOKEN;
    }
  });

  it("pushSponsorToCrm is idempotent on SUCCESS CrmSync rows", async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue({
      id: "es_1",
      eventId: "evt_1",
      paid: true,
      boothNumber: "A1",
      notes: null,
      event: { id: "evt_1", slug: "demo", name: "Demo Event" },
      sponsor: {
        companyName: "Acme",
        contactName: "Jane Doe",
        contactEmail: "jane@acme.test",
        contactPhone: null,
        website: "https://acme.test",
      },
      tier: { name: "Gold" },
    });
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      enabled: true,
      config: { boardId: "222", sponsorsBoardId: "333" },
    });
    mocks.crmSyncFindFirst.mockResolvedValue({
      id: "sync_s1",
      crmRecordId: "item_s1",
    });

    process.env.MONDAY_API_TOKEN = "monday_live_test_token";
    const result = await pushSponsorToCrm("es_1", "monday");
    delete process.env.MONDAY_API_TOKEN;

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      crmRecordId: "item_s1",
      recordType: "sponsor",
    });
    expect(mocks.crmSyncCreate).not.toHaveBeenCalled();
  });

  it("sync layer no-ops without writing FAILED when token is unset", async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      id: "reg_2",
      email: "b@example.com",
      firstName: "B",
      lastName: "abbage",
      organization: null,
      jobTitle: null,
      eventId: "evt_1",
      event: { id: "evt_1", slug: "demo", name: "Demo Event" },
      ticketType: { name: "VIP" },
    });
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      enabled: true,
      config: { boardId: "111" },
    });
    mocks.crmSyncFindFirst.mockResolvedValue(null);

    const result = await pushRegistrationToCrm("reg_2", "monday");
    expect(result.success).toBe(false);
    expect(result.skipped).toBe(true);
    expect(result.error).toMatch(/not configured|API token/i);
    expect(mocks.crmSyncCreate).not.toHaveBeenCalled();
  });
});
