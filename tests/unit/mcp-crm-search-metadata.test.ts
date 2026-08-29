/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  listCrmPeople: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    auditLog: { create: vi.fn() },
  },
}));
vi.mock("@/lib/crm/subject-commands", () => ({
  addCrmNote: vi.fn(),
  addCrmTask: vi.fn(),
  assignCrmTag: vi.fn(),
}));

vi.mock("@/lib/crm/contact-history", () => ({
  getCrmContactRoleHistory: vi.fn(),
}));

vi.mock("@/lib/crm/people-read", () => ({
  listCrmPeople: mocks.listCrmPeople,
}));

vi.mock("@/lib/crm/support-case-read", () => ({
  listSupportCases: vi.fn(),
}));

vi.mock("@/lib/crm/renewal-read", () => ({
  listUnrenewedSponsors: vi.fn(),
}));

vi.mock("@/lib/crm/subject-bundle", () => ({
  getCrmSubjectBundle: vi.fn(),
}));

vi.mock("@/lib/crm/pipeline-command", () => ({
  setCrmPipelineStage: vi.fn(),
}));

vi.mock("@/lib/crm/pipeline-read", () => ({
  listCrmPipelineDeals: vi.fn(),
}));

import { MCP_CRM_TOOLS } from "@/lib/mcp-crm";
import type { McpAuthContext } from "@/lib/mcp-acl";

describe("crm_search_contacts fallback metadata (#1611)", () => {
  it("returns bounded-list fallback sources under the authorized event", async () => {
    mocks.eventFindUnique.mockResolvedValue({ slug: "event-one" });
    mocks.listCrmPeople.mockResolvedValue({
      people: [],
      nextCursor: "next",
      pageSize: 50,
      truncated: false,
      legacyFallbackSources: ["speaker", "volunteer"],
    });
    const tool = MCP_CRM_TOOLS.find(
      (candidate) => candidate.name === "crm_search_contacts",
    );
    expect(tool).toBeDefined();

    const result = (await tool!.handler(
      { eventId: "evt-attacker", q: "vip" },
      {
        keyId: "key-1",
        eventId: "evt-1",
        scopes: ["mcp"],
        role: "event_admin",
      } satisfies McpAuthContext,
      "evt-1",
    )) as Record<string, unknown>;

    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { id: "evt-1" },
      select: { slug: true },
    });
    expect(mocks.listCrmPeople).toHaveBeenCalledWith("evt-1", "event-one", {
      q: "vip",
      kind: null,
      cursor: null,
      limit: null,
      includeOrganizationProspects: false,
    });
    expect(result).toMatchObject({
      eventId: "evt-1",
      nextCursor: "next",
      pageSize: 50,
      legacyFallbackSources: ["speaker", "volunteer"],
    });
  });
});
