/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  contactLinkFindFirst: vi.fn(),
  listCrmPeople: vi.fn(),
  getCrmContactRoleHistory: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    crmContactLink: { findFirst: mocks.contactLinkFindFirst },
    auditLog: { create: vi.fn() },
  },
}));

vi.mock("@/lib/crm/contact-history", () => ({
  getCrmContactRoleHistory: mocks.getCrmContactRoleHistory,
}));

vi.mock("@/lib/crm/subject-commands", () => ({
  addCrmNote: vi.fn(),
  addCrmTask: vi.fn(),
  assignCrmTag: vi.fn(),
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

import { authorizeToolCall, type McpAuthContext } from "@/lib/mcp-acl";
import { MCP_CRM_TOOLS } from "@/lib/mcp-crm";

const searchTool = MCP_CRM_TOOLS.find(
  (candidate) => candidate.name === "crm_search_contacts",
)!;

const eventAdmin: McpAuthContext = {
  keyId: "event-a-key",
  eventId: "event-a",
  scopes: ["mcp"],
  role: "event_admin",
};

const systemWideClerk: McpAuthContext = {
  keyId: "clerk-admin",
  clerkUserId: "clerk-admin",
  principalType: "CLERK",
  eventId: null,
  scopes: ["mcp"],
  role: "cos_admin",
};

const linkedPerson = {
  kind: "PARTNER",
  kinds: ["PARTNER"],
  id: "partner-a",
  contactId: "contact-a" as string | null,
  name: "A Linked",
  email: "a-linked@example.com",
  organization: "A Corp",
  roles: ["Partner"],
  tags: [],
  openTaskCount: 0,
  href: "/organizer/events/event-a/crm/people/PARTNER/partner-a",
  isProspect: true,
};

function searchResult(people = [linkedPerson]) {
  return {
    people,
    nextCursor: null,
    pageSize: 50,
    truncated: false,
    legacyFallbackSources: [],
  };
}

describe("crm_search_contacts event membership (#1659)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue({ slug: "event-a" });
    mocks.contactLinkFindFirst.mockResolvedValue({ id: "link-a" });
    mocks.listCrmPeople.mockResolvedValue(searchResult());
    mocks.getCrmContactRoleHistory.mockResolvedValue({
      available: true,
      contact: { id: "contact-a" },
      roles: [
        {
          linkId: "link-a",
          subjectKind: "PARTNER",
          subjectId: "partner-a",
          roleLabel: "Partner",
          eventId: "event-a",
          eventName: "Event A",
          eventSlug: "event-a",
          eventStart: "2026-09-15T13:00:00.000Z",
          eventEnd: "2026-09-15T21:00:00.000Z",
          linkedAt: "2026-08-02T00:00:00.000Z",
        },
      ],
    });
  });

  it("derives strict query mode and membership event from authorized context", async () => {
    const result = await searchTool.handler(
      {
        eventId: "event-b",
        q: "linked",
        kind: "PARTNER",
        cursor: "opaque",
        limit: 1,
        includeHistory: false,
      },
      eventAdmin,
      "event-a",
    );

    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { id: "event-a" },
      select: { slug: true },
    });
    expect(mocks.listCrmPeople).toHaveBeenCalledWith("event-a", "event-a", {
      q: "linked",
      kind: "PARTNER",
      cursor: "opaque",
      limit: 1,
      includeOrganizationProspects: false,
    });
    expect(result).toMatchObject({
      eventId: "event-a",
      people: [expect.objectContaining({ contactId: "contact-a" })],
    });
    expect(mocks.contactLinkFindFirst).not.toHaveBeenCalled();
  });

  it("preserves organization-wide prospects for a system-wide caller", async () => {
    await searchTool.handler(
      { q: "prospect", includeHistory: false },
      systemWideClerk,
      "event-a",
    );

    expect(mocks.listCrmPeople).toHaveBeenCalledWith("event-a", "event-a", {
      q: "prospect",
      kind: null,
      cursor: null,
      limit: null,
      includeOrganizationProspects: true,
    });
  });

  it("re-proves event membership before returning complete role history", async () => {
    const result = (await searchTool.handler(
      { includeHistory: true },
      eventAdmin,
      "event-a",
    )) as {
      people: Array<{ contactId: string | null; roleHistory?: unknown }>;
    };

    expect(mocks.contactLinkFindFirst).toHaveBeenCalledWith({
      where: { contactId: "contact-a", eventId: "event-a" },
      select: { id: true },
    });
    expect(mocks.contactLinkFindFirst.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.getCrmContactRoleHistory.mock.invocationCallOrder[0],
    );
    expect(result.people[0]).toMatchObject({
      contactId: "contact-a",
      roleHistory: [
        expect.objectContaining({
          eventId: "event-a",
          subjectId: "partner-a",
        }),
      ],
    });
  });

  it("fails closed before the unscoped history loader when membership is absent", async () => {
    mocks.contactLinkFindFirst.mockResolvedValue(null);

    await expect(
      searchTool.handler({ includeHistory: true }, eventAdmin, "event-a"),
    ).rejects.toThrow("Contact is not associated with this event");

    expect(mocks.getCrmContactRoleHistory).not.toHaveBeenCalled();
  });

  it("does not perform a contact-link lookup for legacy fallback rows", async () => {
    mocks.listCrmPeople.mockResolvedValue(
      searchResult([
        {
          ...linkedPerson,
          id: "registration-fallback",
          contactId: null,
          kind: "REGISTRATION",
          kinds: ["REGISTRATION"],
        },
      ]),
    );

    const result = (await searchTool.handler(
      { includeHistory: true },
      eventAdmin,
      "event-a",
    )) as { people: Array<{ roleHistory?: unknown }> };

    expect(mocks.contactLinkFindFirst).not.toHaveBeenCalled();
    expect(mocks.getCrmContactRoleHistory).not.toHaveBeenCalled();
    expect(result.people[0].roleHistory).toBeNull();
  });

  it("keeps an event-id mismatch denied at the router boundary", () => {
    expect(authorizeToolCall("event", eventAdmin, "event-b")).toMatchObject({
      ok: false,
    });
  });
});
