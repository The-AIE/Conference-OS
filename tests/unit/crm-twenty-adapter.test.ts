/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTwentyAdapter,
  isTwentyConfigured,
  mapRecordToTwentyBody,
  TwentyAdapter,
} from "@/lib/crm/twenty";
import { getCrmAdapter } from "@/lib/crm/adapter";


function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("TwentyAdapter (#881)", () => {
  beforeEach(() => {
    delete process.env.TWENTY_API_KEY;
    delete process.env.TWENTY_BASE_URL;
  });

  it("is a graceful no-op when TWENTY_API_KEY is unset", async () => {
    expect(isTwentyConfigured({})).toBe(false);
    expect(isTwentyConfigured({ TWENTY_API_KEY: "  " })).toBe(false);
    expect(isTwentyConfigured({ TWENTY_API_KEY: "replace-me" })).toBe(false);

    const adapter = new TwentyAdapter({ apiKey: null });
    expect(adapter.isConfigured()).toBe(false);
    expect(adapter.provider).toBe("twenty");
    expect(adapter.batchLimits).toEqual({
      maxRequestsPerMinute: 100,
      maxRecordsPerBatch: 60,
    });

    const push = await adapter.push({
      eventId: "e1",
      recordType: "registration",
      recordId: "r1",
      name: "Ada",
    });
    expect(push.success).toBe(false);
    expect(push.skipped).toBe(true);
    expect(push.error).toMatch(/not configured/i);

    const test = await adapter.testConnection();
    expect(test.ok).toBe(false);
  });

  it("push creates a person via REST Bearer auth", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toContain("/rest/people");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer twenty_live_test_key");
      expect(headers.Authorization).not.toContain("undefined");
      const body = JSON.parse(String(init?.body));
      expect(body.name.firstName).toBe("Ada");
      expect(body.emails.primaryEmail).toBe("ada@example.com");
      // Token must never appear in body
      expect(JSON.stringify(body)).not.toContain("twenty_live_test_key");
      return jsonResponse({ data: { id: "person_1" } });
    });

    const adapter = createTwentyAdapter({
      apiKey: "twenty_live_test_key",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const result = await adapter.push({
      eventId: "evt_1",
      recordType: "registration",
      recordId: "reg_1",
      name: "Ada Lovelace",
      email: "ada@example.com",
      boardId: "people",
      fields: { first_name: "Ada", last_name: "Lovelace" },
    });

    expect(result).toEqual({ success: true, crmRecordId: "person_1" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("pushBatch posts ≤60 records to /rest/batch/{object}", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toMatch(/\/rest\/batch\/people$/);
      const body = JSON.parse(String(init?.body)) as unknown[];
      expect(body).toHaveLength(2);
      return jsonResponse({
        data: [{ id: "p1" }, { id: "p2" }],
      });
    });

    const adapter = new TwentyAdapter({
      apiKey: "twenty_live_test_key",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      provisionCustomObjects: false,
    });

    const results = await adapter.pushBatch([
      {
        eventId: "e",
        recordType: "registration",
        recordId: "r1",
        name: "A",
        boardId: "people",
      },
      {
        eventId: "e",
        recordType: "registration",
        recordId: "r2",
        name: "B",
        boardId: "people",
      },
    ]);

    expect(results).toEqual([
      { success: true, crmRecordId: "p1" },
      { success: true, crmRecordId: "p2" },
    ]);
  });

  it("testConnection hits /rest/people with Bearer header", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toContain("/rest/people");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer k");
      return jsonResponse({ data: [] });
    });

    const adapter = new TwentyAdapter({
      apiKey: "k",
      baseUrl: "https://crm.example.com",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const result = await adapter.testConnection();
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/crm\.example\.com/);
  });

  it("ensureObjectMetadata provisions custom objects via metadata API", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/rest/metadata/objects") && init?.method === "GET") {
        return jsonResponse({ data: { objects: [{ namePlural: "people" }] } });
      }
      if (u.includes("/rest/metadata/objects") && init?.method === "POST") {
        const body = JSON.parse(String(init?.body));
        expect(body.namePlural).toBe("registrations");
        expect(body.nameSingular).toBe("registration");
        return jsonResponse({ data: { id: "meta_1" } }, 201);
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });

    const adapter = new TwentyAdapter({
      apiKey: "k",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const first = await adapter.ensureObjectMetadata("registrations");
    expect(first).toEqual({ ok: true, created: true });

    // Cached — no more network
    fetchImpl.mockClear();
    const second = await adapter.ensureObjectMetadata("registrations");
    expect(second).toEqual({ ok: true, created: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("getCrmAdapter('twenty') returns TwentyAdapter", async () => {
    process.env.TWENTY_API_KEY = "twenty_live_test_key";
    const adapter = await getCrmAdapter("twenty");
    expect(adapter).not.toBeNull();
    expect(adapter?.provider).toBe("twenty");
    expect(adapter?.isConfigured()).toBe(true);
    expect(typeof adapter?.pushBatch).toBe("function");
    delete process.env.TWENTY_API_KEY;
  });

  it("mapRecordToTwentyBody shapes people and companies", () => {
    const person = mapRecordToTwentyBody(
      {
        eventId: "e",
        recordType: "registration",
        recordId: "r",
        name: "Grace Hopper",
        email: "grace@navy.mil",
        fields: { job_title: "Rear Admiral" },
      },
      "people",
    );
    expect(person).toMatchObject({
      name: { firstName: "Grace", lastName: "Hopper" },
      emails: { primaryEmail: "grace@navy.mil" },
      jobTitle: "Rear Admiral",
      conferenceOsRecordId: "r",
    });

    const company = mapRecordToTwentyBody(
      {
        eventId: "e",
        recordType: "sponsor",
        recordId: "s",
        name: "Acme",
        fields: { company: "Acme", website: "https://acme.test" },
      },
      "companies",
    );
    expect(company).toMatchObject({
      name: "Acme",
      domainName: {
        primaryLinkUrl: "https://acme.test",
      },
      conferenceOsRecordId: "s",
    });
  });
});
