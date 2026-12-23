/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  eventFindUnique: vi.fn(),
  organizationFindFirst: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  tagFindMany: vi.fn(),
  taskGroupBy: vi.fn(),
  supportCaseFindMany: vi.fn(),
  contactLinkFindMany: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdminOrDemoEvent: (...args: unknown[]) => dbMocks.authorize(...args),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      findUnique: (...args: unknown[]) => dbMocks.eventFindUnique(...args),
    },
    organization: {
      findFirst: (...args: unknown[]) => dbMocks.organizationFindFirst(...args),
    },
    eventSponsor: {
      findMany: (...args: unknown[]) => dbMocks.eventSponsorFindMany(...args),
    },
    crmTagAssignment: {
      findMany: (...args: unknown[]) => dbMocks.tagFindMany(...args),
    },
    crmTask: {
      groupBy: (...args: unknown[]) => dbMocks.taskGroupBy(...args),
    },
    supportCase: {
      findMany: (...args: unknown[]) => dbMocks.supportCaseFindMany(...args),
    },
    crmContactLink: {
      findMany: (...args: unknown[]) => dbMocks.contactLinkFindMany(...args),
    },
    $queryRaw: (...args: unknown[]) => dbMocks.queryRaw(...args),
  },
}));

import {
  SPONSOR_PORTFOLIO_DEFAULT_PAGE_SIZE,
  SPONSOR_PORTFOLIO_MAX_PAGE_SIZE,
  SPONSOR_JOIN_CANDIDATE_LIMIT,
  SPONSOR_SUPPORT_CANDIDATE_LIMIT,
  SPONSOR_UNQUALIFIED_DEFAULT_PAGE_SIZE,
  SPONSOR_UNQUALIFIED_MAX_PAGE_SIZE,
  SPONSOR_WORKSPACE_MAX_DB_OPERATIONS,
  buildSponsorDealHref,
  buildSponsorSupportCaseHref,
  buildUnqualifiedSponsorCasesQuery,
  createSponsorshipWorkspaceReader,
  decodeSponsorCandidateCursor,
  decodeSponsorPortfolioCursor,
  readSponsorshipWorkspace,
  sponsorSupportCandidateWhere,
  type SponsorshipWorkspaceReadDependencies,
} from "../../src/lib/crm/sponsorship-workspace-read";

function sqlText(sql: { strings: readonly string[] }): string {
  return sql.strings.join("?").replace(/\s+/g, " ").trim();
}

function deal(id: string, createdAt: Date, sponsorId = `sponsor-${id}`) {
  return {
    id,
    sponsorId,
    invoiceSentDate: null,
    invoiceReference: null,
    paid: false,
    pipelineStage: "PROPOSAL" as const,
    pipelineAmountCents: 25_000,
    expectedCloseAt: new Date("2026-10-15T12:00:00.000Z"),
    createdAt,
    sponsor: {
      companyName: `Company ${id}`,
      contactName: "Legacy Contact",
      contactEmail: "legacy@example.test",
      contacts: [{ name: "Primary Contact", email: "primary@example.test" }],
    },
    tier: { name: "Gold" },
  };
}

function supportCase(
  id: string,
  input: {
    email?: string;
    subjectKind?: "EVENT_SPONSOR" | "SPONSOR_CONTACT" | "REGISTRATION" | null;
    subjectKindKey?: string | null;
    subjectId?: string | null;
    updatedAt?: Date;
  } = {},
) {
  return {
    id,
    number: Number(id.replaceAll(/\D/g, "")) || 1,
    priority: "HIGH" as const,
    subject: `Subject ${id}`,
    fromEmail: input.email ?? `${id}@example.test`,
    fromName: `Sender ${id}`,
    subjectKind: input.subjectKind ?? null,
    subjectKindKey: input.subjectKindKey ?? null,
    subjectId: input.subjectId ?? null,
    updatedAt: input.updatedAt ?? new Date("2026-08-29T12:00:00.000Z"),
    queue: { slug: "sponsors" },
  };
}

function dependencies(
  overrides: Partial<SponsorshipWorkspaceReadDependencies> = {},
): SponsorshipWorkspaceReadDependencies {
  return {
    authorize: vi.fn(async () => ({ mode: "admin" as const, readOnly: false })),
    findEvent: vi.fn(async (slug) => ({ id: "event-1", slug, name: "Summit" })),
    findSiteOrganization: vi.fn(async () => ({ id: "org-1" })),
    findPortfolio: vi.fn(async () => []),
    findTags: vi.fn(async () => []),
    countOpenTasks: vi.fn(async () => []),
    findSupportCandidates: vi.fn(async () => []),
    findSenderLinks: vi.fn(async () => []),
    findCandidateDeals: vi.fn(async () => []),
    findUnqualifiedCases: vi.fn(async () => []),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.authorize.mockResolvedValue({ mode: "admin", readOnly: false });
  dbMocks.eventFindUnique.mockResolvedValue({
    id: "event-1",
    slug: "summit",
    name: "Summit",
  });
  dbMocks.organizationFindFirst.mockResolvedValue({ id: "org-1" });
  dbMocks.eventSponsorFindMany.mockResolvedValue([]);
  dbMocks.tagFindMany.mockResolvedValue([]);
  dbMocks.taskGroupBy.mockResolvedValue([]);
  dbMocks.supportCaseFindMany.mockResolvedValue([]);
  dbMocks.contactLinkFindMany.mockResolvedValue([]);
  dbMocks.queryRaw.mockResolvedValue([]);
});

describe("CRM sponsorship workspace read model", () => {
  it("authorizes before issuing any read-model database operation", async () => {
    const denied = new Error("denied");
    const deps = dependencies({
      authorize: vi.fn(async () => {
        throw denied;
      }),
    });

    await expect(createSponsorshipWorkspaceReader(deps)("summit")).rejects.toBe(
      denied,
    );
    expect(deps.findEvent).not.toHaveBeenCalled();
    expect(deps.findPortfolio).not.toHaveBeenCalled();
    expect(deps.findSupportCandidates).not.toHaveBeenCalled();
  });

  it("uses 50 by default, excludes the lookahead from enrichment, and cursors from the last exposed row", async () => {
    const source = Array.from({ length: 51 }, (_, index) =>
      deal(
        `deal-${String(index + 1).padStart(2, "0")}`,
        new Date(Date.UTC(2026, 7, 29, 12, 0, 51 - index)),
      ),
    );
    const deps = dependencies({ findPortfolio: vi.fn(async () => source) });
    const result = await createSponsorshipWorkspaceReader(deps)("summit");

    expect(deps.findPortfolio).toHaveBeenCalledWith(
      "event-1",
      SPONSOR_PORTFOLIO_DEFAULT_PAGE_SIZE,
      null,
    );
    expect(result?.portfolio.rows).toHaveLength(50);
    expect(result?.portfolio.hasMore).toBe(true);
    expect(result?.portfolio.rows.at(-1)?.id).toBe("deal-50");
    expect(
      decodeSponsorPortfolioCursor(result?.portfolio.nextPortfolioCursor),
    ).toEqual({
      createdAt: source[49].createdAt.toISOString(),
      id: "deal-50",
    });
    const exposedIds = source.slice(0, 50).map((row) => row.id);
    expect(deps.findTags).toHaveBeenCalledWith("event-1", exposedIds);
    expect(deps.countOpenTasks).toHaveBeenCalledWith("event-1", exposedIds);
    expect(exposedIds).not.toContain("deal-51");
  });

  it("caps oversized pages at 200 and decodes the stable tuple cursor", async () => {
    const cursor = Buffer.from(
      JSON.stringify({
        createdAt: "2026-08-20T10:00:00.000Z",
        id: "deal-boundary",
      }),
    ).toString("base64url");
    const deps = dependencies();

    await createSponsorshipWorkspaceReader(deps)("summit", {
      pageSize: 999,
      portfolioCursor: cursor,
    });

    expect(deps.findPortfolio).toHaveBeenCalledWith(
      "event-1",
      SPONSOR_PORTFOLIO_MAX_PAGE_SIZE,
      {
        createdAt: "2026-08-20T10:00:00.000Z",
        id: "deal-boundary",
      },
    );
  });

  it("pages unqualified cases independently at 25 by default and cursors from the last exposed row", async () => {
    const unqualifiedRows = Array.from({ length: 26 }, (_, index) => ({
      ...supportCase(`case-${index + 1}`, {
        updatedAt: new Date(Date.UTC(2026, 7, 29, 12, 0, 26 - index)),
      }),
      resolution: "no_sender_match" as const,
    }));
    const deps = dependencies({
      findUnqualifiedCases: vi.fn(async () => unqualifiedRows),
    });

    const result = await createSponsorshipWorkspaceReader(deps)("summit");

    expect(deps.findUnqualifiedCases).toHaveBeenCalledWith(
      "event-1",
      "org-1",
      SPONSOR_UNQUALIFIED_DEFAULT_PAGE_SIZE,
      null,
    );
    expect(result?.supportCandidates).toMatchObject({
      status: "available",
      value: {
        hasMore: true,
        unqualifiedPageSize: SPONSOR_UNQUALIFIED_DEFAULT_PAGE_SIZE,
      },
    });
    if (result?.supportCandidates.status !== "available") {
      throw new Error("unqualified support page unexpectedly unavailable");
    }
    expect(result.supportCandidates.value.unlinked).toHaveLength(25);
    expect(result.supportCandidates.value.unlinked.at(-1)?.id).toBe("case-25");
    expect(
      decodeSponsorCandidateCursor(
        result.supportCandidates.value.nextUnqualifiedCursor,
      ),
    ).toEqual({
      updatedAt: unqualifiedRows[24].updatedAt.toISOString(),
      id: "case-25",
    });
  });

  it("builds the exact event-scoped SQL resolution before ordering and the bounded lookahead", () => {
    const query = buildUnqualifiedSponsorCasesQuery({
      eventId: "event-1",
      organizationId: "org-1",
      pageSize: 999,
      cursor: {
        updatedAt: "2026-08-20T10:00:00.000Z",
        id: "case-boundary",
      },
    });
    const text = sqlText(query);

    expect(text).toContain('c."eventId" = ?');
    expect(text).toContain('q."eventId" = ?');
    expect(text).toContain("c.status IN ('OPEN', 'PENDING')");
    expect(text).toContain("\"queueSlug\" = 'sponsors'");
    expect(text).toContain('contact_link."eventId" = ?');
    expect(text).toContain('deal."eventId" = ?');
    expect(text).toContain('direct_deal."eventId" = ?');
    expect(text).toContain('WHERE "resolvedDealId" IS NULL');
    expect(text).toContain('ORDER BY "updatedAt" DESC, id DESC');
    expect(query.values).toContain(SPONSOR_UNQUALIFIED_MAX_PAGE_SIZE + 1);
    expect(query.values).toContain("case-boundary");
  });

  it("resolves explicit subjects before sender fallback and leaves invalid, conflicting, and ambiguous cases unlinked", async () => {
    const candidates = [
      supportCase("case-1", {
        email: "direct@example.test",
        subjectKind: "EVENT_SPONSOR",
        subjectId: "deal-1",
      }),
      supportCase("case-2", {
        email: "unique@example.test",
        subjectKind: "EVENT_SPONSOR",
        subjectId: "cross-event-deal",
      }),
      supportCase("case-3", {
        subjectKind: "SPONSOR_CONTACT",
        subjectId: "sponsor-1",
      }),
      supportCase("case-4", {
        subjectKind: "SPONSOR_CONTACT",
        subjectId: "sponsor-many",
      }),
      supportCase("case-5", {
        email: "conflict@example.test",
        subjectKind: "SPONSOR_CONTACT",
        subjectId: "sponsor-1",
      }),
      supportCase("case-6", { email: "unique@example.test" }),
      supportCase("case-7", { email: "ambiguous@example.test" }),
      supportCase("case-8", { email: "missing@example.test" }),
      supportCase("case-9", {
        email: "unique@example.test",
        subjectKind: "EVENT_SPONSOR",
        subjectKindKey: "registration",
        subjectId: "cross-event-deal",
      }),
      supportCase("case-10", {
        subjectKind: "EVENT_SPONSOR",
        subjectKindKey: "invalid-transition-key",
        subjectId: "deal-1",
      }),
    ];
    const deps = dependencies({
      findPortfolio: vi.fn(async () => [
        deal("deal-1", new Date(), "sponsor-1"),
      ]),
      findSupportCandidates: vi.fn(async () => candidates),
      findSenderLinks: vi.fn(async () => [
        { subjectId: "deal-1", contact: { email: "direct@example.test" } },
        { subjectId: "deal-2", contact: { email: "unique@example.test" } },
        { subjectId: "deal-2", contact: { email: "conflict@example.test" } },
        { subjectId: "deal-1", contact: { email: "ambiguous@example.test" } },
        { subjectId: "deal-2", contact: { email: "ambiguous@example.test" } },
      ]),
      findCandidateDeals: vi.fn(async () => [
        { id: "deal-1", sponsorId: "sponsor-1" },
        { id: "deal-2", sponsorId: "sponsor-many" },
        { id: "deal-3", sponsorId: "sponsor-many" },
      ]),
      findUnqualifiedCases: vi.fn(async () => [
        {
          ...candidates[1],
          resolution: "invalid_explicit_subject" as const,
        },
        {
          ...candidates[3],
          resolution: "ambiguous_current_event_deals" as const,
        },
        {
          ...candidates[4],
          resolution: "conflicting_sender_link" as const,
        },
        {
          ...candidates[6],
          resolution: "ambiguous_sender_matches" as const,
        },
        { ...candidates[7], resolution: "no_sender_match" as const },
      ]),
    });

    const result = await createSponsorshipWorkspaceReader(deps)("summit");
    const row = result!.portfolio.rows[0];
    expect(row.conversation).toMatchObject({
      status: "available",
      value: { openCaseCount: 3 },
    });
    const unlinked =
      result!.supportCandidates.status === "available"
        ? result!.supportCandidates.value.unlinked
        : [];
    expect(unlinked.map((item) => [item.id, item.resolution])).toEqual([
      ["case-2", "invalid_explicit_subject"],
      ["case-4", "ambiguous_current_event_deals"],
      ["case-5", "conflicting_sender_link"],
      ["case-7", "ambiguous_sender_matches"],
      ["case-8", "no_sender_match"],
    ]);
    expect(unlinked.map((item) => item.id)).not.toContain("case-9");
  });

  it("bounds the candidate scan at 500 and derives continuation from candidate 500, never the lookahead", async () => {
    const candidates = Array.from({ length: 501 }, (_, index) =>
      supportCase(`case-${index + 1}`, {
        email: "invalid",
        updatedAt: new Date(Date.UTC(2026, 7, 29, 12, 0, 500 - index)),
      }),
    );
    const deps = dependencies({
      findSupportCandidates: vi.fn(async () => candidates),
    });
    const result = await createSponsorshipWorkspaceReader(deps)("summit");

    expect(result?.supportCandidateScan).toMatchObject({
      status: "available",
      value: {
        scanned: SPONSOR_SUPPORT_CANDIDATE_LIMIT,
        truncated: true,
      },
    });
    if (result?.supportCandidateScan.status !== "available") {
      throw new Error("support provider unexpectedly unavailable");
    }
    expect(
      decodeSponsorCandidateCursor(
        result.supportCandidateScan.value.nextCandidateCursor,
      ),
    ).toEqual({
      updatedAt: candidates[499].updatedAt.toISOString(),
      id: candidates[499].id,
    });
  });

  it("fails the support provider closed when sender-link cardinality exceeds its explicit bound", async () => {
    const deps = dependencies({
      findPortfolio: vi.fn(async () => [deal("deal-1", new Date())]),
      findSupportCandidates: vi.fn(async () => [
        supportCase("case-1", { email: "person@example.test" }),
      ]),
      findSenderLinks: vi.fn(async () =>
        Array.from(
          { length: SPONSOR_JOIN_CANDIDATE_LIMIT + 1 },
          (_, index) => ({
            subjectId: `deal-${index}`,
            contact: { email: "person@example.test" },
          }),
        ),
      ),
    });

    const result = await createSponsorshipWorkspaceReader(deps)("summit");

    expect(result?.portfolio.rows[0].conversation).toEqual({
      status: "unavailable",
    });
    expect(result?.supportCandidateScan).toEqual({ status: "unavailable" });
    expect(result?.supportCandidates).toMatchObject({
      status: "available",
      value: { unlinked: [] },
    });
    expect(result?.providerErrors).toContainEqual(
      expect.objectContaining({ provider: "support" }),
    );
    expect(deps.findCandidateDeals).not.toHaveBeenCalled();
  });

  it("surfaces provider failures without dropping deal identity or converting failures to zero", async () => {
    const deps = dependencies({
      findPortfolio: vi.fn(async () => [deal("deal-1", new Date())]),
      findTags: vi.fn(async () => {
        throw new Error("tags offline");
      }),
      countOpenTasks: vi.fn(async () => [
        { subjectId: "deal-1", _count: { _all: 2 } },
      ]),
      findSupportCandidates: vi.fn(async () => {
        throw new Error("support offline");
      }),
    });

    const result = await createSponsorshipWorkspaceReader(deps)("summit");

    expect(result?.portfolio.rows).toHaveLength(1);
    expect(result?.portfolio.rows[0].tags).toEqual({ status: "unavailable" });
    expect(result?.portfolio.rows[0].tasks).toEqual({
      status: "available",
      value: { openCount: 2 },
    });
    expect(result?.portfolio.rows[0].conversation).toEqual({
      status: "unavailable",
    });
    expect(result?.supportCandidateScan).toEqual({ status: "unavailable" });
    expect(result?.supportCandidates).toMatchObject({
      status: "available",
      value: { unlinked: [] },
    });
    expect(result?.providerErrors.map((error) => error.provider)).toEqual([
      "tags",
      "support",
    ]);
  });

  it("holds the worst-case read below the ten-operation ceiling", async () => {
    const deps = dependencies({
      findPortfolio: vi.fn(async () => [deal("deal-1", new Date())]),
      findSupportCandidates: vi.fn(async () => [
        supportCase("case-1", {
          email: "person@example.test",
          subjectKind: "EVENT_SPONSOR",
          subjectId: "deal-1",
        }),
      ]),
      findSenderLinks: vi.fn(async () => [
        { subjectId: "deal-1", contact: { email: "person@example.test" } },
      ]),
      findCandidateDeals: vi.fn(async () => [
        { id: "deal-1", sponsorId: "sponsor-deal-1" },
      ]),
    });
    const result = await createSponsorshipWorkspaceReader(deps)("summit");

    expect(result?.observedDbOperations).toBe(9);
    expect(SPONSOR_WORKSPACE_MAX_DB_OPERATIONS).toBe(9);
    expect(SPONSOR_WORKSPACE_MAX_DB_OPERATIONS).toBeLessThanOrEqual(10);
  });

  it("issues exact event-scoped production predicates and stable descending orders", async () => {
    const portfolioCursor = Buffer.from(
      JSON.stringify({
        createdAt: "2026-08-20T10:00:00.000Z",
        id: "deal-boundary",
      }),
    ).toString("base64url");
    const candidateCursor = Buffer.from(
      JSON.stringify({
        updatedAt: "2026-08-19T10:00:00.000Z",
        id: "case-boundary",
      }),
    ).toString("base64url");

    await readSponsorshipWorkspace("summit", {
      pageSize: 200,
      portfolioCursor,
      candidateCursor,
      unqualifiedPageSize: 999,
      unqualifiedCursor: candidateCursor,
    });

    expect(dbMocks.authorize).toHaveBeenCalledWith("summit");
    expect(dbMocks.eventSponsorFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId: "event-1",
          sponsor: { NOT: { contactEmail: { endsWith: "@tombstone.invalid" } } },
          OR: [
            { createdAt: { lt: new Date("2026-08-20T10:00:00.000Z") } },
            {
              createdAt: new Date("2026-08-20T10:00:00.000Z"),
              id: { lt: "deal-boundary" },
            },
          ],
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 201,
      }),
    );
    expect(dbMocks.supportCaseFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eventId: "event-1",
          queue: { eventId: "event-1" },
          status: { in: ["OPEN", "PENDING"] },
          AND: expect.arrayContaining([
            {
              OR: [
                { updatedAt: { lt: new Date("2026-08-19T10:00:00.000Z") } },
                {
                  updatedAt: new Date("2026-08-19T10:00:00.000Z"),
                  id: { lt: "case-boundary" },
                },
              ],
            },
          ]),
        }),
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: 501,
      }),
    );
    const unqualifiedSql = dbMocks.queryRaw.mock.calls[0][0] as {
      strings: readonly string[];
      values: unknown[];
    };
    expect(sqlText(unqualifiedSql)).toContain(
      'ORDER BY "updatedAt" DESC, id DESC',
    );
    expect(unqualifiedSql.values).toContain(
      SPONSOR_UNQUALIFIED_MAX_PAGE_SIZE + 1,
    );
    expect(unqualifiedSql.values).toContain("case-boundary");
  });

  it("exports reusable event/deal/status candidate predicates and canonical detail hrefs", () => {
    expect(
      sponsorSupportCandidateWhere({
        eventId: "event-1",
        eventSponsor: { id: "deal-1", sponsorId: "sponsor-1" },
        statuses: ["PENDING"],
      }),
    ).toEqual({
      eventId: "event-1",
      queue: { eventId: "event-1" },
      status: { in: ["PENDING"] },
      AND: [
        {
          OR: [
            { queue: { eventId: "event-1", slug: "sponsors" } },
            { subjectKindKey: "event_sponsor", subjectId: "deal-1" },
            { subjectKindKey: "sponsor_contact", subjectId: "sponsor-1" },
            {
              subjectKind: "EVENT_SPONSOR",
              subjectId: "deal-1",
              OR: [
                { subjectKindKey: null },
                {
                  subjectKindKey: {
                    notIn: [
                      "registration",
                      "speaker",
                      "sponsor_contact",
                      "event_sponsor",
                      "vendor",
                      "volunteer",
                      "partner",
                    ],
                  },
                },
              ],
            },
            {
              subjectKind: "SPONSOR_CONTACT",
              subjectId: "sponsor-1",
              OR: [
                { subjectKindKey: null },
                {
                  subjectKindKey: {
                    notIn: [
                      "registration",
                      "speaker",
                      "sponsor_contact",
                      "event_sponsor",
                      "vendor",
                      "volunteer",
                      "partner",
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    });
    expect(buildSponsorDealHref("summit", "deal-1")).toBe(
      "/organizer/events/summit/crm/pipeline/deals/deal-1",
    );
    expect(buildSponsorSupportCaseHref("summit", "case-1")).toBe(
      "/organizer/events/summit/support/cases/case-1",
    );
  });
});
