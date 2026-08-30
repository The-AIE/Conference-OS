/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  organizationFindFirst: vi.fn(),
  crmContactFindMany: vi.fn(),
  taskFindFirst: vi.fn(),
  deliverableFindMany: vi.fn(),
  queryRaw: vi.fn(),
  messageFindMany: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdminOrDemoEvent: (...args: unknown[]) => dbMocks.authorize(...args),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    eventSponsor: {
      findFirst: (...args: unknown[]) =>
        dbMocks.eventSponsorFindFirst(...args),
    },
    organization: {
      findFirst: (...args: unknown[]) =>
        dbMocks.organizationFindFirst(...args),
    },
    crmContact: {
      findMany: (...args: unknown[]) => dbMocks.crmContactFindMany(...args),
    },
    crmTask: {
      findFirst: (...args: unknown[]) => dbMocks.taskFindFirst(...args),
    },
    crmDeliverable: {
      findMany: (...args: unknown[]) => dbMocks.deliverableFindMany(...args),
    },
    supportCaseMessage: {
      findMany: (...args: unknown[]) => dbMocks.messageFindMany(...args),
    },
    $queryRaw: (...args: unknown[]) => dbMocks.queryRaw(...args),
  },
}));

import {
  SPONSOR_DEAL_CONTEXT_MAX_DB_OPERATIONS,
  SPONSOR_DEAL_CONVERSATION_MAX_DB_OPERATIONS,
  SPONSOR_DEAL_DETAIL_MAX_DB_OPERATIONS,
  SPONSOR_MESSAGE_DEFAULT_PAGE_SIZE,
  SPONSOR_MESSAGE_MAX_PAGE_SIZE,
  createSponsorshipDealDetailReader,
  decodeSponsorMessageCursor,
  readSponsorshipDealDetail,
  type SponsorDealSourceRow,
  type SponsorshipDealDetailReadDependencies,
} from "../../src/lib/crm/sponsorship-deal-detail-read";
import {
  SPONSOR_LINKED_CASE_DEFAULT_PAGE_SIZE,
  SPONSOR_LINKED_CASE_MAX_PAGE_SIZE,
  decodeSponsorCandidateCursor,
  type LinkedSponsorCaseRow,
} from "../../src/lib/crm/sponsorship-workspace-read";

function deal(): SponsorDealSourceRow {
  return {
    id: "deal-1",
    sponsorId: "sponsor-1",
    paid: false,
    pipelineStage: "PROPOSAL",
    pipelineAmountCents: 25_000,
    expectedCloseAt: new Date("2026-10-15T12:00:00.000Z"),
    notes: "Review the proposal.",
    createdAt: new Date("2026-08-20T12:00:00.000Z"),
    event: { id: "event-1", slug: "summit", name: "Summit" },
    sponsor: {
      companyName: "Northstar Cloud",
      website: "https://northstar.example",
    },
    tier: { name: "Gold" },
  };
}

function supportCase(index: number): LinkedSponsorCaseRow {
  return {
    id: `case-${String(index).padStart(3, "0")}`,
    number: index,
    priority: "HIGH",
    subject: `Sponsor question ${index}`,
    fromEmail: `person-${index}@example.test`,
    fromName: `Person ${index}`,
    subjectKind: "EVENT_SPONSOR",
    subjectKindKey: "event_sponsor",
    subjectId: "deal-1",
    updatedAt: new Date(Date.UTC(2026, 7, 29, 12, 0, 60 - index)),
    queue: { slug: "sponsors" },
  };
}

function message(index: number) {
  return {
    id: `message-${String(index).padStart(3, "0")}`,
    direction: "INBOUND" as const,
    fromEmail: "person@example.test",
    toEmails: ["sponsors@example.test"],
    subject: `Message ${index}`,
    bodyText: `Body ${index}`,
    createdAt: new Date(Date.UTC(2026, 7, 29, 12, 0, 120 - index)),
  };
}

function dependencies(
  overrides: Partial<SponsorshipDealDetailReadDependencies> = {},
): SponsorshipDealDetailReadDependencies {
  return {
    authorize: vi.fn(async () => ({ mode: "admin" as const, readOnly: false })),
    findDeal: vi.fn(async () => deal()),
    findDealPeople: vi.fn(async () => [
      {
        id: "crm-contact-1",
        firstName: "Omar",
        lastName: "Rahman",
        email: "omar@northstar.example",
        jobTitle: "Partnerships",
        organizationId: "org-1",
      },
    ]),
    findNextTask: vi.fn(async () => ({
      id: "task-1",
      title: "Review proposal",
      dueAt: new Date("2026-09-04T12:00:00.000Z"),
      createdAt: new Date("2026-08-20T12:00:00.000Z"),
    })),
    findFulfillment: vi.fn(async () => [
      {
        id: "deliverable-1",
        name: "Logo pack",
        description: null,
        kind: "ASSET" as const,
        status: "PENDING" as const,
        dueAt: new Date("2026-09-10T12:00:00.000Z"),
        caseId: "case-chaser",
      },
    ]),
    findSiteOrganization: vi.fn(async () => ({ id: "site-org" })),
    findLinkedCases: vi.fn(async () => []),
    findMessages: vi.fn(async () => []),
    ...overrides,
  };
}

function sqlText(sql: { strings: readonly string[] }): string {
  return sql.strings.join("?").replace(/\s+/g, " ").trim();
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.authorize.mockResolvedValue({ mode: "admin", readOnly: false });
  dbMocks.eventSponsorFindFirst.mockResolvedValue(deal());
  dbMocks.organizationFindFirst.mockResolvedValue({
    id: "org-a-oldest",
    crmContacts: [
      {
        id: "a-contact",
        firstName: "Oldest",
        lastName: "Org",
        email: "old@a.example",
        jobTitle: null,
      },
    ],
  });
  dbMocks.crmContactFindMany.mockResolvedValue([]);
  dbMocks.taskFindFirst.mockResolvedValue(null);
  dbMocks.deliverableFindMany.mockResolvedValue([]);
  dbMocks.queryRaw.mockResolvedValue([]);
  dbMocks.messageFindMany.mockResolvedValue([]);
});

describe("CRM sponsorship deal detail read model", () => {
  it("authorizes before every database operation and returns null only for a missing event-scoped EventSponsor", async () => {
    const denied = new Error("denied");
    const deniedDeps = dependencies({
      authorize: vi.fn(async () => {
        throw denied;
      }),
    });

    await expect(
      createSponsorshipDealDetailReader(deniedDeps)("summit", "deal-1"),
    ).rejects.toBe(denied);
    expect(deniedDeps.findDeal).not.toHaveBeenCalled();

    const missingDeps = dependencies({ findDeal: vi.fn(async () => null) });
    await expect(
      createSponsorshipDealDetailReader(missingDeps)("summit", "deal-foreign"),
    ).resolves.toBeNull();
    expect(missingDeps.findDeal).toHaveBeenCalledWith("summit", "deal-foreign");
    expect(missingDeps.findDealPeople).not.toHaveBeenCalled();
    expect(missingDeps.findLinkedCases).not.toHaveBeenCalled();
  });

  it("uses exact default and maximum linked-case boundaries and cursors from the last exposed row", async () => {
    const rows = Array.from({ length: 51 }, (_, index) =>
      supportCase(index + 1),
    );
    const findLinkedCases = vi.fn(async () => rows.slice(0, 26));
    const deps = dependencies({ findLinkedCases });
    const reader = createSponsorshipDealDetailReader(deps);

    const first = await reader("summit", "deal-1");
    expect(findLinkedCases).toHaveBeenCalledWith(
      "event-1",
      "site-org",
      "deal-1",
      SPONSOR_LINKED_CASE_DEFAULT_PAGE_SIZE,
      null,
    );
    expect(first?.linkedCases).toMatchObject({
      status: "available",
      value: { hasMore: true, casePageSize: 25 },
    });
    if (first?.linkedCases.status !== "available") {
      throw new Error("linked cases unexpectedly unavailable");
    }
    expect(first.linkedCases.value.cases).toHaveLength(25);
    expect(first.linkedCases.value.cases.at(-1)?.id).toBe("case-025");
    expect(
      decodeSponsorCandidateCursor(
        first.linkedCases.value.nextCaseCursor,
      ),
    ).toEqual({
      updatedAt: rows[24].updatedAt.toISOString(),
      id: "case-025",
    });

    findLinkedCases.mockResolvedValueOnce(rows);
    const capped = await reader("summit", "deal-1", { casePageSize: 999 });
    expect(findLinkedCases).toHaveBeenLastCalledWith(
      "event-1",
      "site-org",
      "deal-1",
      SPONSOR_LINKED_CASE_MAX_PAGE_SIZE,
      null,
    );
    if (capped?.linkedCases.status !== "available") {
      throw new Error("linked cases unexpectedly unavailable");
    }
    expect(capped.linkedCases.value.cases).toHaveLength(50);
    expect(capped.linkedCases.value.cases.at(-1)?.id).toBe("case-050");
  });

  it("loads messages for at most one exposed case with exact 50/100 tuple boundaries", async () => {
    const cases = [supportCase(1), supportCase(2)];
    const defaultMessages = Array.from({ length: 51 }, (_, index) =>
      message(index + 1),
    );
    const findMessages = vi.fn(async () => defaultMessages);
    const deps = dependencies({
      findLinkedCases: vi.fn(async () => cases),
      findMessages,
    });
    const reader = createSponsorshipDealDetailReader(deps);

    const result = await reader("summit", "deal-1", {
      selectedCaseId: "case-001",
    });
    expect(findMessages).toHaveBeenCalledTimes(1);
    expect(findMessages).toHaveBeenCalledWith(
      "event-1",
      "case-001",
      SPONSOR_MESSAGE_DEFAULT_PAGE_SIZE,
      null,
    );
    expect(result?.selectedConversation.status).toBe("available");
    if (result?.selectedConversation.status !== "available") {
      throw new Error("selected conversation unexpectedly unavailable");
    }
    expect(result.selectedConversation.value.messages).toHaveLength(50);
    expect(result.selectedConversation.value.messages.at(-1)?.id).toBe(
      "message-050",
    );
    expect(
      decodeSponsorMessageCursor(
        result.selectedConversation.value.nextMessageCursor,
      ),
    ).toEqual({
      createdAt: defaultMessages[49].createdAt.toISOString(),
      id: "message-050",
    });

    const maxMessages = Array.from({ length: 101 }, (_, index) =>
      message(index + 1),
    );
    findMessages.mockResolvedValueOnce(maxMessages);
    const capped = await reader("summit", "deal-1", {
      selectedCaseId: "case-001",
      messagePageSize: 999,
    });
    expect(findMessages).toHaveBeenLastCalledWith(
      "event-1",
      "case-001",
      SPONSOR_MESSAGE_MAX_PAGE_SIZE,
      null,
    );
    if (capped?.selectedConversation.status !== "available") {
      throw new Error("selected conversation unexpectedly unavailable");
    }
    expect(capped.selectedConversation.value.messages).toHaveLength(100);
    expect(capped.selectedConversation.value.messages.at(-1)?.id).toBe(
      "message-100",
    );
  });

  it("denies malformed, multiple, and foreign selections without probing messages", async () => {
    const findMessages = vi.fn(async () => [message(1)]);
    const reader = createSponsorshipDealDetailReader(
      dependencies({
        findLinkedCases: vi.fn(async () => [supportCase(1)]),
        findMessages,
      }),
    );

    const malformed = await reader("summit", "deal-1", {
      selectedCaseId: " ",
    });
    expect(malformed?.selectedConversation).toEqual({
      status: "denied",
      reason: "INVALID_SELECTED_CASE",
    });

    const multiple = await reader("summit", "deal-1", {
      selectedCaseId: ["case-001", "case-002"],
    });
    expect(multiple?.selectedConversation).toEqual({
      status: "denied",
      reason: "MULTIPLE_SELECTED_CASES",
    });

    const foreign = await reader("summit", "deal-1", {
      selectedCaseId: "case-other-event",
    });
    expect(foreign?.selectedConversation).toEqual({
      status: "denied",
      reason: "NOT_IN_EXPOSED_CASE_PAGE",
    });
    expect(findMessages).not.toHaveBeenCalled();
  });

  it("keeps provider failures narrow instead of converting them to empty deal state", async () => {
    const result = await createSponsorshipDealDetailReader(
      dependencies({
        findDealPeople: vi.fn(async () => {
          throw new Error("people offline");
        }),
        findNextTask: vi.fn(async () => {
          throw new Error("tasks offline");
        }),
        findFulfillment: vi.fn(async () => []),
        findSiteOrganization: vi.fn(async () => {
          throw new Error("organization offline");
        }),
      }),
    )("summit", "deal-1", { selectedCaseId: "case-001" });

    expect(result?.deal.id).toBe("deal-1");
    expect(result?.dealContacts).toEqual({ status: "unavailable" });
    expect(result?.nextTask).toEqual({ status: "unavailable" });
    expect(result?.fulfillment).toMatchObject({
      status: "available",
      value: { items: [] },
    });
    expect(result?.linkedCases).toEqual({ status: "unavailable" });
    expect(result?.selectedConversation).toEqual({ status: "unavailable" });
    expect(result?.providerErrors.map((error) => error.provider)).toEqual([
      "people",
      "tasks",
      "support",
    ]);
  });

  it("uses the canonical site organization for sender conflict resolution even without deal people", async () => {
    const findLinkedCases = vi.fn(async () => [supportCase(1)]);
    const result = await createSponsorshipDealDetailReader(
      dependencies({
        findDealPeople: vi.fn(async () => []),
        findSiteOrganization: vi.fn(async () => ({ id: "canonical-org" })),
        findLinkedCases,
      }),
    )("summit", "deal-1");

    expect(findLinkedCases).toHaveBeenCalledWith(
      "event-1",
      "canonical-org",
      "deal-1",
      SPONSOR_LINKED_CASE_DEFAULT_PAGE_SIZE,
      null,
    );
    expect(result?.linkedCases).toMatchObject({
      status: "available",
      value: { cases: [{ id: "case-001" }] },
    });
    expect(result?.dealContacts).toMatchObject({
      status: "available",
      value: { contacts: [] },
    });
  });

  it("keeps support resolution available when only the deal-people provider fails", async () => {
    const findLinkedCases = vi.fn(async () => [supportCase(1)]);
    const result = await createSponsorshipDealDetailReader(
      dependencies({
        findDealPeople: vi.fn(async () => {
          throw new Error("people offline");
        }),
        findSiteOrganization: vi.fn(async () => ({ id: "canonical-org" })),
        findLinkedCases,
      }),
    )("summit", "deal-1");

    expect(findLinkedCases).toHaveBeenCalledWith(
      "event-1",
      "canonical-org",
      "deal-1",
      SPONSOR_LINKED_CASE_DEFAULT_PAGE_SIZE,
      null,
    );
    expect(result?.linkedCases).toMatchObject({
      status: "available",
      value: { cases: [{ id: "case-001" }] },
    });
    expect(result?.providerErrors.map((error) => error.provider)).toEqual([
      "people",
    ]);
  });

  it("keeps the linked-case page available when only the selected message provider fails", async () => {
    const result = await createSponsorshipDealDetailReader(
      dependencies({
        findLinkedCases: vi.fn(async () => [supportCase(1)]),
        findMessages: vi.fn(async () => {
          throw new Error("messages offline");
        }),
      }),
    )("summit", "deal-1", { selectedCaseId: "case-001" });

    expect(result?.linkedCases).toMatchObject({
      status: "available",
      value: { cases: [{ id: "case-001" }] },
    });
    expect(result?.selectedConversation).toEqual({ status: "unavailable" });
    expect(result?.providerErrors).toEqual([
      expect.objectContaining({ provider: "messages" }),
    ]);
  });

  it("emits canonical support deep links for linked cases and fulfillment chasers", async () => {
    const result = await createSponsorshipDealDetailReader(
      dependencies({ findLinkedCases: vi.fn(async () => [supportCase(1)]) }),
    )("summit", "deal-1");

    if (result?.linkedCases.status !== "available") {
      throw new Error("linked cases unexpectedly unavailable");
    }
    expect(result.linkedCases.value.cases[0].href).toBe(
      "/organizer/events/summit/support/cases/case-001",
    );
    if (result.fulfillment.status !== "available") {
      throw new Error("fulfillment unexpectedly unavailable");
    }
    expect(result.fulfillment.value.items[0].supportCaseHref).toBe(
      "/organizer/events/summit/support/cases/case-chaser",
    );
  });

  it("returns deal-linked contacts for organization B when an older organization A also exists", async () => {
    dbMocks.crmContactFindMany.mockResolvedValue([
      {
        id: "b-contact",
        firstName: "Belonging",
        lastName: "Deal",
        email: "bee@b.example",
        jobTitle: "Partner",
        organizationId: "org-b",
      },
    ]);

    const result = await readSponsorshipDealDetail("summit", "deal-1");

    expect(dbMocks.organizationFindFirst).toHaveBeenCalledWith({
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    expect(dbMocks.crmContactFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          links: {
            some: expect.objectContaining({ eventId: "event-1" }),
          },
        },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
        take: 51,
      }),
    );
    expect(result?.dealContacts).toMatchObject({
      status: "available",
      value: {
        contacts: [
          expect.objectContaining({
            id: "b-contact",
            email: "bee@b.example",
            name: "Belonging Deal",
            scope: "deal",
          }),
        ],
        truncated: false,
      },
    });
    if (result?.dealContacts.status !== "available") {
      throw new Error("deal contacts unexpectedly unavailable");
    }
    expect(result.dealContacts.value.contacts).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "a-contact" })]),
    );
  });

  it("spy-counts production Prisma calls, proves event/deal scope, and has zero per-case message fan-out", async () => {
    dbMocks.queryRaw.mockResolvedValue([supportCase(1), supportCase(2)]);
    dbMocks.messageFindMany.mockResolvedValue([message(1)]);
    const caseCursor = Buffer.from(
      JSON.stringify({
        updatedAt: "2026-08-28T12:00:00.000Z",
        id: "case-boundary",
      }),
    ).toString("base64url");
    const messageCursor = Buffer.from(
      JSON.stringify({
        createdAt: "2026-08-27T12:00:00.000Z",
        id: "message-boundary",
      }),
    ).toString("base64url");

    const result = await readSponsorshipDealDetail("summit", "deal-1", {
      casePageSize: 50,
      caseCursor,
      selectedCaseId: "case-001",
      messagePageSize: 100,
      messageCursor,
    });

    expect(dbMocks.authorize).toHaveBeenCalledWith("summit");
    expect(dbMocks.eventSponsorFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "deal-1", event: { slug: "summit" } },
      }),
    );
    expect(dbMocks.crmContactFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          links: {
            some: expect.objectContaining({ eventId: "event-1" }),
          },
        },
      }),
    );
    expect(dbMocks.taskFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eventId: "event-1",
          completedAt: null,
        }),
      }),
    );
    expect(dbMocks.deliverableFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ eventId: "event-1" }),
      }),
    );
    expect(dbMocks.organizationFindFirst).toHaveBeenCalledWith({
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });

    const linkedSql = dbMocks.queryRaw.mock.calls[0][0] as {
      strings: readonly string[];
      values: unknown[];
    };
    expect(sqlText(linkedSql)).toContain('c."eventId" = ?');
    expect(sqlText(linkedSql)).toContain('q."eventId" = ?');
    expect(sqlText(linkedSql)).toContain('WHERE "resolvedDealId" = ?');
    expect(sqlText(linkedSql)).not.toContain("c.status IN");
    expect(sqlText(linkedSql)).toContain(
      'ORDER BY "updatedAt" DESC, id DESC',
    );
    expect(linkedSql.values).toContain("deal-1");
    expect(linkedSql.values).toContain(51);
    expect(linkedSql.values).toContain("case-boundary");
    expect(linkedSql.values).toContainEqual(
      new Date("2026-08-28T12:00:00.000Z"),
    );

    expect(dbMocks.messageFindMany).toHaveBeenCalledTimes(1);
    expect(dbMocks.messageFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          caseId: "case-001",
          case: { eventId: "event-1" },
          OR: [
            {
              createdAt: { lt: new Date("2026-08-27T12:00:00.000Z") },
            },
            {
              createdAt: new Date("2026-08-27T12:00:00.000Z"),
              id: { lt: "message-boundary" },
            },
          ],
        }),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 101,
      }),
    );

    const prismaCallCount =
      dbMocks.eventSponsorFindFirst.mock.calls.length +
      dbMocks.crmContactFindMany.mock.calls.length +
      dbMocks.taskFindFirst.mock.calls.length +
      dbMocks.deliverableFindMany.mock.calls.length +
      dbMocks.organizationFindFirst.mock.calls.length +
      dbMocks.queryRaw.mock.calls.length +
      dbMocks.messageFindMany.mock.calls.length;
    expect(prismaCallCount).toBe(7);
    expect(prismaCallCount).toBeLessThanOrEqual(
      SPONSOR_DEAL_DETAIL_MAX_DB_OPERATIONS,
    );
    expect(result?.observedDbOperations).toEqual({
      dealContext: 4,
      conversation: 3,
      total: 7,
    });
    expect(result?.observedDbOperations.dealContext).toBeLessThanOrEqual(
      SPONSOR_DEAL_CONTEXT_MAX_DB_OPERATIONS,
    );
    expect(result?.observedDbOperations.conversation).toBeLessThanOrEqual(
      SPONSOR_DEAL_CONVERSATION_MAX_DB_OPERATIONS,
    );
  });
});
