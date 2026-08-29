/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import {
  Prisma,
  type CrmPipelineStage,
  type CrmSubjectKind,
  type SupportCasePriority,
  type SupportCaseStatus,
} from "@prisma/client";
/*
 * Keep the Prisma value import above: the independently paged unqualified-case
 * query needs a parameterized SQL CTE because Prisma's object query API cannot
 * paginate after the correlated sender/deal cardinality decision.
 */
import { requireAdminOrDemoEvent } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { resolvePipelineStage } from "@/lib/crm/local-core";
import {
  CRM_SUBJECT_KIND_KEYS,
  resolveSubjectKindKey,
  SUBJECT_KIND_ENUM_TO_KEY,
} from "@/lib/crm/registry";

export const SPONSOR_PORTFOLIO_DEFAULT_PAGE_SIZE = 50;
export const SPONSOR_PORTFOLIO_MAX_PAGE_SIZE = 200;
export const SPONSOR_UNQUALIFIED_DEFAULT_PAGE_SIZE = 25;
export const SPONSOR_UNQUALIFIED_MAX_PAGE_SIZE = 50;
export const SPONSOR_LINKED_CASE_DEFAULT_PAGE_SIZE = 25;
export const SPONSOR_LINKED_CASE_MAX_PAGE_SIZE = 50;
export const SPONSOR_SUPPORT_CANDIDATE_LIMIT = 500;
export const SPONSOR_JOIN_CANDIDATE_LIMIT = 2_000;
export const SPONSOR_WORKSPACE_MAX_DB_OPERATIONS = 9;

type AccessMode = Awaited<ReturnType<typeof requireAdminOrDemoEvent>>;

export type SponsorshipWorkspaceEventDto = {
  id: string;
  slug: string;
  name: string;
};

export type SponsorPortfolioSourceRow = {
  id: string;
  sponsorId: string;
  paid: boolean;
  pipelineStage: CrmPipelineStage | null;
  pipelineAmountCents: number | null;
  expectedCloseAt: Date | null;
  createdAt: Date;
  sponsor: {
    companyName: string;
    contactName: string;
    contactEmail: string;
    contacts: Array<{ name: string; email: string }>;
  };
  tier: { name: string };
};

type TagSourceRow = {
  subjectId: string;
  tag: { name: string };
};

type TaskCountSourceRow = {
  subjectId: string;
  _count: { _all: number };
};

export type SponsorSupportCandidate = {
  id: string;
  number: number;
  priority: SupportCasePriority;
  subject: string;
  fromEmail: string;
  fromName: string | null;
  subjectKind: CrmSubjectKind | null;
  subjectKindKey: string | null;
  subjectId: string | null;
  updatedAt: Date;
  queue: { slug: string };
};

export type SponsorSenderLinkCandidate = {
  subjectId: string;
  contact: { email: string };
};

export type SponsorCandidateDeal = {
  id: string;
  sponsorId: string;
};

export type UnqualifiedSponsorCaseRow = SponsorSupportCandidate & {
  resolution: UnlinkedSponsorCase["resolution"];
};

export type LinkedSponsorCaseRow = SponsorSupportCandidate;

export type SponsorshipWorkspaceProvider = "tags" | "tasks" | "support";

export type SponsorshipWorkspaceProviderError = {
  provider: SponsorshipWorkspaceProvider;
  code: "PROVIDER_UNAVAILABLE";
  message: string;
};

export type AvailableValue<T> = { status: "available"; value: T };
export type UnavailableValue = { status: "unavailable" };
export type ProviderValue<T> = AvailableValue<T> | UnavailableValue;

export type SponsorPortfolioCursor = {
  createdAt: string;
  id: string;
};

export type SponsorCandidateCursor = {
  updatedAt: string;
  id: string;
};

export type SponsorPortfolioInput = {
  pageSize?: number;
  portfolioCursor?: string | null;
  candidateCursor?: string | null;
  unqualifiedPageSize?: number;
  unqualifiedCursor?: string | null;
};

export type SponsorCaseSummary = {
  id: string;
  number: number;
  priority: SupportCasePriority;
  subject: string;
  fromEmail: string;
  fromName: string | null;
  updatedAt: string;
  href: string;
};

export type UnlinkedSponsorCase = SponsorCaseSummary & {
  resolution:
    | "invalid_explicit_subject"
    | "no_current_event_deal"
    | "ambiguous_current_event_deals"
    | "conflicting_sender_link"
    | "no_sender_match"
    | "ambiguous_sender_matches";
};

export type SponsorPortfolioRow = {
  id: string;
  kind: "EVENT_SPONSOR";
  companyName: string;
  primaryContact: { name: string | null; email: string | null };
  tierName: string;
  stage: CrmPipelineStage;
  paid: boolean;
  amountCents: number | null;
  expectedCloseAt: string | null;
  createdAt: string;
  href: string;
  tags: ProviderValue<string[]>;
  tasks: ProviderValue<{ openCount: number }>;
  conversation: ProviderValue<{
    openCaseCount: number;
    latestCase: SponsorCaseSummary | null;
    complete: boolean;
  }>;
};

export type SponsorshipWorkspaceDto = {
  event: SponsorshipWorkspaceEventDto & AccessMode;
  portfolio: {
    rows: SponsorPortfolioRow[];
    hasMore: boolean;
    nextPortfolioCursor: string | null;
    cursor: string | null;
    pageSize: number;
  };
  supportCandidates: ProviderValue<{
    unlinked: UnlinkedSponsorCase[];
    hasMore: boolean;
    nextUnqualifiedCursor: string | null;
    cursor: string | null;
    unqualifiedPageSize: number;
  }>;
  supportCandidateScan: ProviderValue<{
    truncated: boolean;
    nextCandidateCursor: string | null;
    scanned: number;
  }>;
  providerErrors: SponsorshipWorkspaceProviderError[];
  observedDbOperations: number;
};

export type SponsorshipWorkspaceReadDependencies = {
  authorize(eventSlug: string): Promise<AccessMode>;
  findEvent(eventSlug: string): Promise<SponsorshipWorkspaceEventDto | null>;
  findSiteOrganization(): Promise<{ id: string } | null>;
  findPortfolio(
    eventId: string,
    pageSize: number,
    cursor: SponsorPortfolioCursor | null,
  ): Promise<SponsorPortfolioSourceRow[]>;
  findTags(eventId: string, dealIds: string[]): Promise<TagSourceRow[]>;
  countOpenTasks(
    eventId: string,
    dealIds: string[],
  ): Promise<TaskCountSourceRow[]>;
  findSupportCandidates(
    eventId: string,
    cursor: SponsorCandidateCursor | null,
  ): Promise<SponsorSupportCandidate[]>;
  findSenderLinks(
    eventId: string,
    organizationId: string,
    emails: string[],
  ): Promise<SponsorSenderLinkCandidate[]>;
  findCandidateDeals(
    eventId: string,
    dealIds: string[],
    sponsorIds: string[],
  ): Promise<SponsorCandidateDeal[]>;
  findUnqualifiedCases(
    eventId: string,
    organizationId: string | null,
    pageSize: number,
    cursor: SponsorCandidateCursor | null,
  ): Promise<UnqualifiedSponsorCaseRow[]>;
};

export type ResolvedSponsorSupportCandidates = {
  casesByDealId: Map<string, SponsorCaseSummary[]>;
  unlinked: UnlinkedSponsorCase[];
  truncated: boolean;
  nextCandidateCursor: string | null;
  scanned: number;
};

function clampPageSize(pageSize: number | undefined): number {
  if (pageSize == null || !Number.isFinite(pageSize)) {
    return SPONSOR_PORTFOLIO_DEFAULT_PAGE_SIZE;
  }
  return Math.min(
    SPONSOR_PORTFOLIO_MAX_PAGE_SIZE,
    Math.max(1, Math.trunc(pageSize)),
  );
}

function clampUnqualifiedPageSize(pageSize: number | undefined): number {
  if (pageSize == null || !Number.isFinite(pageSize)) {
    return SPONSOR_UNQUALIFIED_DEFAULT_PAGE_SIZE;
  }
  return Math.min(
    SPONSOR_UNQUALIFIED_MAX_PAGE_SIZE,
    Math.max(1, Math.trunc(pageSize)),
  );
}

function clampLinkedCasePageSize(pageSize: number | undefined): number {
  if (pageSize == null || !Number.isFinite(pageSize)) {
    return SPONSOR_LINKED_CASE_DEFAULT_PAGE_SIZE;
  }
  return Math.min(
    SPONSOR_LINKED_CASE_MAX_PAGE_SIZE,
    Math.max(1, Math.trunc(pageSize)),
  );
}

function encodeCursor(cursor: SponsorPortfolioCursor | SponsorCandidateCursor) {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor<T extends "createdAt" | "updatedAt">(
  encoded: string | null | undefined,
  timeKey: T,
): ({ id: string } & Record<T, string>) | null {
  if (!encoded || encoded.length > 1024) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const id = typeof parsed.id === "string" ? parsed.id.trim() : "";
    const rawTime = parsed[timeKey];
    if (!id || typeof rawTime !== "string") return null;
    const date = new Date(rawTime);
    if (Number.isNaN(date.getTime())) return null;
    return { id, [timeKey]: date.toISOString() } as {
      id: string;
    } & Record<T, string>;
  } catch {
    return null;
  }
}

export function decodeSponsorPortfolioCursor(
  encoded: string | null | undefined,
): SponsorPortfolioCursor | null {
  return decodeCursor(encoded, "createdAt");
}

export function encodeSponsorPortfolioCursor(
  cursor: SponsorPortfolioCursor,
): string {
  return encodeCursor(cursor);
}

export function decodeSponsorCandidateCursor(
  encoded: string | null | undefined,
): SponsorCandidateCursor | null {
  return decodeCursor(encoded, "updatedAt");
}

export function encodeSponsorCandidateCursor(
  cursor: SponsorCandidateCursor,
): string {
  return encodeCursor(cursor);
}

export function sponsorPortfolioCursorPredicate(
  cursor: SponsorPortfolioCursor | null,
) {
  return cursor
    ? {
        OR: [
          { createdAt: { lt: new Date(cursor.createdAt) } },
          {
            createdAt: new Date(cursor.createdAt),
            id: { lt: cursor.id },
          },
        ],
      }
    : {};
}

export function sponsorCandidateCursorPredicate(
  cursor: SponsorCandidateCursor | null,
) {
  return cursor
    ? {
        OR: [
          { updatedAt: { lt: new Date(cursor.updatedAt) } },
          {
            updatedAt: new Date(cursor.updatedAt),
            id: { lt: cursor.id },
          },
        ],
      }
    : null;
}

function resolvedSubjectKindSql(alias: Prisma.Sql): Prisma.Sql {
  const legacyBranches = Object.entries(SUBJECT_KIND_ENUM_TO_KEY).map(
    ([legacyKind, key]) => Prisma.sql`WHEN ${legacyKind} THEN ${key}`,
  );
  return Prisma.sql`
    CASE
      WHEN ${alias}."subjectKindKey" IN (${Prisma.join(CRM_SUBJECT_KIND_KEYS)})
        THEN ${alias}."subjectKindKey"
      ELSE CASE ${alias}."subjectKind"::text
        ${Prisma.join(legacyBranches, " ")}
        ELSE NULL
      END
    END
  `;
}

type ResolvedSponsorCasesQueryInput = {
  eventId: string;
  organizationId: string | null;
  pageSize: number;
  cursor: SponsorCandidateCursor | null;
  linkedDealId: string | null;
  openOnly: boolean;
};

/**
 * Shared deterministic sponsor-case resolver used by both the portfolio's
 * needs-linking page and one deal's linked-case page. Resolution must happen
 * before LIMIT so either surface gets exact tuple pagination.
 */
function buildResolvedSponsorCasesQuery(
  input: ResolvedSponsorCasesQueryInput,
): Prisma.Sql {
  const cursorClause = input.cursor
    ? Prisma.sql`
        AND (
          c."updatedAt" < ${new Date(input.cursor.updatedAt)}
          OR (
            c."updatedAt" = ${new Date(input.cursor.updatedAt)}
            AND c.id < ${input.cursor.id}
          )
        )
      `
    : Prisma.empty;
  const caseKind = resolvedSubjectKindSql(Prisma.sql`c`);
  const linkKind = resolvedSubjectKindSql(Prisma.sql`contact_link`);
  const statusClause = input.openOnly
    ? Prisma.sql`AND c.status IN ('OPEN', 'PENDING')`
    : Prisma.empty;
  const resolvedDealClause = input.linkedDealId
    ? Prisma.sql`"resolvedDealId" = ${input.linkedDealId}`
    : Prisma.sql`"resolvedDealId" IS NULL`;

  return Prisma.sql`
    WITH base_cases AS (
      SELECT
        c.id,
        c.number,
        c.priority,
        c.subject,
        c."subjectId",
        c."fromEmail",
        c."fromName",
        c."subjectKind",
        c."subjectKindKey",
        c."updatedAt",
        q.slug AS "queueSlug",
        ${caseKind} AS "resolvedKind"
      FROM "SupportCase" c
      INNER JOIN "SupportQueue" q ON q.id = c."queueId"
      WHERE c."eventId" = ${input.eventId}
        AND q."eventId" = ${input.eventId}
        ${statusClause}
        ${cursorClause}
    ),
    candidates AS (
      SELECT *
      FROM base_cases
      WHERE "queueSlug" = 'sponsors'
        OR "resolvedKind" IN ('event_sponsor', 'sponsor_contact')
    ),
    sender_cardinality AS (
      SELECT
        candidate.id AS "caseId",
        COUNT(DISTINCT deal.id)::integer AS count,
        MIN(deal.id) AS "onlyDealId"
      FROM candidates candidate
      INNER JOIN "CrmContact" contact
        ON contact."organizationId" = ${input.organizationId}
        AND POSITION('@' IN TRIM(candidate."fromEmail")) > 0
        AND LOWER(LEFT(TRIM(contact.email), 320)) =
            LOWER(LEFT(TRIM(candidate."fromEmail"), 320))
      INNER JOIN "CrmContactLink" contact_link
        ON contact_link."contactId" = contact.id
        AND contact_link."eventId" = ${input.eventId}
      INNER JOIN "EventSponsor" deal
        ON deal.id = contact_link."subjectId"
        AND deal."eventId" = ${input.eventId}
      WHERE ${linkKind} = 'event_sponsor'
      GROUP BY candidate.id
    ),
    sponsor_cardinality AS (
      SELECT
        candidate.id AS "caseId",
        COUNT(DISTINCT deal.id)::integer AS count,
        MIN(deal.id) AS "onlyDealId"
      FROM candidates candidate
      INNER JOIN "EventSponsor" deal
        ON deal."sponsorId" = candidate."subjectId"
        AND deal."eventId" = ${input.eventId}
      WHERE candidate."resolvedKind" = 'sponsor_contact'
      GROUP BY candidate.id
    ),
    resolved AS (
      SELECT
        candidate.*,
        CASE
          WHEN candidate."resolvedKind" = 'event_sponsor'
            THEN direct_deal.id
          WHEN candidate."resolvedKind" = 'sponsor_contact'
            AND COALESCE(sponsor_match.count, 0) = 1
            AND (
              COALESCE(sender_match.count, 0) = 0
              OR (
                sender_match.count = 1
                AND sender_match."onlyDealId" = sponsor_match."onlyDealId"
              )
            )
            THEN sponsor_match."onlyDealId"
          WHEN candidate."resolvedKind" NOT IN (
            'event_sponsor', 'sponsor_contact'
          ) OR candidate."resolvedKind" IS NULL
            THEN CASE WHEN sender_match.count = 1
              THEN sender_match."onlyDealId"
              ELSE NULL
            END
          ELSE NULL
        END AS "resolvedDealId",
        CASE
          WHEN candidate."resolvedKind" = 'event_sponsor'
            THEN 'invalid_explicit_subject'
          WHEN candidate."resolvedKind" = 'sponsor_contact'
            AND COALESCE(sponsor_match.count, 0) = 0
            THEN 'no_current_event_deal'
          WHEN candidate."resolvedKind" = 'sponsor_contact'
            AND sponsor_match.count > 1
            THEN 'ambiguous_current_event_deals'
          WHEN candidate."resolvedKind" = 'sponsor_contact'
            THEN 'conflicting_sender_link'
          WHEN COALESCE(sender_match.count, 0) = 0
            THEN 'no_sender_match'
          ELSE 'ambiguous_sender_matches'
        END AS resolution
      FROM candidates candidate
      LEFT JOIN "EventSponsor" direct_deal
        ON direct_deal.id = candidate."subjectId"
        AND direct_deal."eventId" = ${input.eventId}
        AND candidate."resolvedKind" = 'event_sponsor'
      LEFT JOIN sponsor_cardinality sponsor_match
        ON sponsor_match."caseId" = candidate.id
      LEFT JOIN sender_cardinality sender_match
        ON sender_match."caseId" = candidate.id
    )
    SELECT
      id,
      number,
      priority,
      subject,
      "fromEmail",
      "fromName",
      "subjectKind",
      "subjectKindKey",
      "subjectId",
      "updatedAt",
      jsonb_build_object('slug', "queueSlug") AS queue,
      resolution
    FROM resolved
    WHERE ${resolvedDealClause}
    ORDER BY "updatedAt" DESC, id DESC
    LIMIT ${input.pageSize + 1}
  `;
}

/**
 * Resolve and page only unqualified sponsor cases in PostgreSQL.
 */
export function buildUnqualifiedSponsorCasesQuery(input: {
  eventId: string;
  organizationId: string | null;
  pageSize: number;
  cursor: SponsorCandidateCursor | null;
}): Prisma.Sql {
  return buildResolvedSponsorCasesQuery({
    ...input,
    pageSize: clampUnqualifiedPageSize(input.pageSize),
    linkedDealId: null,
    openOnly: true,
  });
}

/**
 * Resolve and page cases that deterministically belong to one EventSponsor.
 */
export function buildLinkedSponsorCasesQuery(input: {
  eventId: string;
  organizationId: string | null;
  eventSponsorId: string;
  pageSize: number;
  cursor: SponsorCandidateCursor | null;
}): Prisma.Sql {
  return buildResolvedSponsorCasesQuery({
    eventId: input.eventId,
    organizationId: input.organizationId,
    pageSize: clampLinkedCasePageSize(input.pageSize),
    cursor: input.cursor,
    linkedDealId: input.eventSponsorId,
    openOnly: false,
  });
}

export function buildSponsorDealHref(
  eventSlug: string,
  eventSponsorId: string,
): string {
  return `/organizer/events/${eventSlug}/crm/people/EVENT_SPONSOR/${eventSponsorId}`;
}

export function buildSponsorSupportCaseHref(
  eventSlug: string,
  supportCaseId: string,
): string {
  return `/organizer/events/${eventSlug}/support/cases/${supportCaseId}`;
}

/**
 * Shared event/status/cursor predicate for bounded support candidate scans.
 * Resolution remains a separate pure step because Prisma cannot express the
 * correlated sender-email cardinality join without raw SQL.
 */
export function sponsorSupportCandidateWhere(input: {
  eventId: string;
  eventSponsor?: { id: string; sponsorId: string };
  statuses?: readonly SupportCaseStatus[];
  cursor?: SponsorCandidateCursor | null;
}) {
  const cursorPredicate = sponsorCandidateCursorPredicate(input.cursor ?? null);
  const statuses: SupportCaseStatus[] = input.statuses
    ? [...input.statuses]
    : ["OPEN", "PENDING"];
  const eventDealPredicates = input.eventSponsor
    ? sponsorEventDealSubjectPredicates(input.eventSponsor.id)
    : null;
  const explicitSponsorPredicates = input.eventSponsor
    ? [
        eventDealPredicates![0],
        {
          subjectKindKey: "sponsor_contact",
          subjectId: input.eventSponsor.sponsorId,
        },
        eventDealPredicates![1],
        legacySubjectKindFallbackWhere(
          "SPONSOR_CONTACT",
          input.eventSponsor.sponsorId,
        ),
      ]
    : [
        { subjectKindKey: "event_sponsor" },
        { subjectKindKey: "sponsor_contact" },
        legacySubjectKindFallbackWhere(["EVENT_SPONSOR", "SPONSOR_CONTACT"]),
      ];
  return {
    eventId: input.eventId,
    queue: { eventId: input.eventId },
    status: { in: statuses },
    AND: [
      {
        OR: [
          { queue: { eventId: input.eventId, slug: "sponsors" } },
          ...explicitSponsorPredicates,
        ],
      },
      ...(cursorPredicate ? [cursorPredicate] : []),
    ],
  };
}

export function sponsorEventDealSubjectPredicates(eventSponsorId: string) {
  return [
    { subjectKindKey: "event_sponsor", subjectId: eventSponsorId },
    legacySubjectKindFallbackWhere("EVENT_SPONSOR", eventSponsorId),
  ] as const;
}

function legacySubjectKindFallbackWhere(
  subjectKind: CrmSubjectKind | CrmSubjectKind[],
  subjectId?: string,
) {
  return {
    subjectKind: Array.isArray(subjectKind) ? { in: subjectKind } : subjectKind,
    ...(subjectId ? { subjectId } : {}),
    OR: [
      { subjectKindKey: null },
      { subjectKindKey: { notIn: [...CRM_SUBJECT_KIND_KEYS] } },
    ],
  };
}

function normalizeEmail(value: string | null | undefined): string | null {
  if (value == null) return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized || !normalized.includes("@")) return null;
  return normalized.slice(0, 320);
}

function caseSummary(
  eventSlug: string,
  row: SponsorSupportCandidate,
): SponsorCaseSummary {
  return {
    id: row.id,
    number: row.number,
    priority: row.priority,
    subject: row.subject,
    fromEmail: row.fromEmail,
    fromName: row.fromName,
    updatedAt: row.updatedAt.toISOString(),
    href: buildSponsorSupportCaseHref(eventSlug, row.id),
  };
}

function mapTags(rows: TagSourceRow[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const row of rows) {
    const tags = result.get(row.subjectId) ?? [];
    tags.push(row.tag.name);
    result.set(row.subjectId, tags);
  }
  return result;
}

function mapTaskCounts(rows: TaskCountSourceRow[]): Map<string, number> {
  return new Map(rows.map((row) => [row.subjectId, row._count._all]));
}

function providerError(
  provider: SponsorshipWorkspaceProvider,
): SponsorshipWorkspaceProviderError {
  return {
    provider,
    code: "PROVIDER_UNAVAILABLE",
    message: `${provider} data is temporarily unavailable`,
  };
}

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}

function addToSetMap(
  map: Map<string, Set<string>>,
  key: string,
  value: string,
) {
  const current = map.get(key) ?? new Set<string>();
  current.add(value);
  map.set(key, current);
}

export function resolveSponsorSupportCandidates(input: {
  eventSlug: string;
  candidates: SponsorSupportCandidate[];
  senderLinks: SponsorSenderLinkCandidate[];
  candidateDeals: SponsorCandidateDeal[];
  truncated: boolean;
}): ResolvedSponsorSupportCandidates {
  const exposedCandidates = input.candidates.slice(
    0,
    SPONSOR_SUPPORT_CANDIDATE_LIMIT,
  );
  const dealIds = new Set(input.candidateDeals.map((deal) => deal.id));
  const dealsBySponsor = new Map<string, Set<string>>();
  for (const deal of input.candidateDeals) {
    addToSetMap(dealsBySponsor, deal.sponsorId, deal.id);
  }

  const senderDeals = new Map<string, Set<string>>();
  for (const link of input.senderLinks) {
    const email = normalizeEmail(link.contact.email);
    if (email && dealIds.has(link.subjectId)) {
      addToSetMap(senderDeals, email, link.subjectId);
    }
  }

  const casesByDealId = new Map<string, SponsorCaseSummary[]>();
  const unlinked: UnlinkedSponsorCase[] = [];

  for (const candidate of exposedCandidates) {
    const kind = resolveSubjectKindKey(candidate);
    const email = normalizeEmail(candidate.fromEmail);
    const senderCandidates = email
      ? (senderDeals.get(email) ?? new Set<string>())
      : new Set<string>();
    let dealId: string | null = null;
    let resolution: UnlinkedSponsorCase["resolution"] | null = null;

    if (kind === "event_sponsor") {
      if (candidate.subjectId && dealIds.has(candidate.subjectId)) {
        dealId = candidate.subjectId;
      } else {
        resolution = "invalid_explicit_subject";
      }
    } else if (kind === "sponsor_contact") {
      const sponsorDeals = candidate.subjectId
        ? (dealsBySponsor.get(candidate.subjectId) ?? new Set<string>())
        : new Set<string>();
      if (sponsorDeals.size === 0) {
        resolution = "no_current_event_deal";
      } else if (sponsorDeals.size > 1) {
        resolution = "ambiguous_current_event_deals";
      } else {
        const onlyDeal = [...sponsorDeals][0];
        if (
          senderCandidates.size === 0 ||
          (senderCandidates.size === 1 && senderCandidates.has(onlyDeal))
        ) {
          dealId = onlyDeal;
        } else {
          resolution = "conflicting_sender_link";
        }
      }
    } else if (senderCandidates.size === 1) {
      dealId = [...senderCandidates][0];
    } else if (senderCandidates.size === 0) {
      resolution = "no_sender_match";
    } else {
      resolution = "ambiguous_sender_matches";
    }

    const summary = caseSummary(input.eventSlug, candidate);
    if (dealId) {
      const current = casesByDealId.get(dealId) ?? [];
      current.push(summary);
      casesByDealId.set(dealId, current);
    } else {
      unlinked.push({ ...summary, resolution: resolution! });
    }
  }

  const last = exposedCandidates.at(-1);
  return {
    casesByDealId,
    unlinked,
    truncated: input.truncated,
    nextCandidateCursor:
      input.truncated && last
        ? encodeCursor({ updatedAt: last.updatedAt.toISOString(), id: last.id })
        : null,
    scanned: exposedCandidates.length,
  };
}

async function loadSupport(
  deps: SponsorshipWorkspaceReadDependencies,
  dbOperation: <T>(operation: () => Promise<T>) => Promise<T>,
  input: {
    eventId: string;
    eventSlug: string;
    organizationId: string | null;
    candidateCursor: SponsorCandidateCursor | null;
  },
): Promise<ResolvedSponsorSupportCandidates> {
  const candidatesWithLookahead = await dbOperation(() =>
    deps.findSupportCandidates(input.eventId, input.candidateCursor),
  );
  const candidates = candidatesWithLookahead.slice(
    0,
    SPONSOR_SUPPORT_CANDIDATE_LIMIT,
  );
  const emails = unique(
    candidates
      .map((candidate) => normalizeEmail(candidate.fromEmail))
      .filter((email): email is string => email !== null),
  );
  const senderLinksWithLookahead =
    input.organizationId && emails.length > 0
      ? await dbOperation(() =>
          deps.findSenderLinks(input.eventId, input.organizationId!, emails),
        )
      : [];
  if (senderLinksWithLookahead.length > SPONSOR_JOIN_CANDIDATE_LIMIT) {
    throw new Error("Sponsorship sender-link candidate limit exceeded");
  }
  const senderLinks = senderLinksWithLookahead;

  const explicitDealIds = candidates
    .filter((candidate) => resolveSubjectKindKey(candidate) === "event_sponsor")
    .map((candidate) => candidate.subjectId)
    .filter((id): id is string => Boolean(id));
  const explicitSponsorIds = candidates
    .filter(
      (candidate) => resolveSubjectKindKey(candidate) === "sponsor_contact",
    )
    .map((candidate) => candidate.subjectId)
    .filter((id): id is string => Boolean(id));
  const candidateDealIds = unique([
    ...explicitDealIds,
    ...senderLinks.map((link) => link.subjectId),
  ]);
  const candidateDealsWithLookahead =
    candidateDealIds.length > 0 || explicitSponsorIds.length > 0
      ? await dbOperation(() =>
          deps.findCandidateDeals(
            input.eventId,
            candidateDealIds,
            unique(explicitSponsorIds),
          ),
        )
      : [];
  if (candidateDealsWithLookahead.length > SPONSOR_JOIN_CANDIDATE_LIMIT) {
    throw new Error("Sponsorship deal-validation candidate limit exceeded");
  }
  const candidateDeals = candidateDealsWithLookahead;

  return resolveSponsorSupportCandidates({
    eventSlug: input.eventSlug,
    candidates,
    senderLinks,
    candidateDeals,
    truncated: candidatesWithLookahead.length > SPONSOR_SUPPORT_CANDIDATE_LIMIT,
  });
}

type UnqualifiedSponsorCasePage = {
  unlinked: UnlinkedSponsorCase[];
  hasMore: boolean;
  nextUnqualifiedCursor: string | null;
  cursor: string | null;
  unqualifiedPageSize: number;
};

async function loadUnqualifiedSponsorCases(
  deps: SponsorshipWorkspaceReadDependencies,
  dbOperation: <T>(operation: () => Promise<T>) => Promise<T>,
  input: {
    eventId: string;
    eventSlug: string;
    organizationId: string | null;
    pageSize: number;
    cursor: SponsorCandidateCursor | null;
  },
): Promise<UnqualifiedSponsorCasePage> {
  const rowsWithLookahead = await dbOperation(() =>
    deps.findUnqualifiedCases(
      input.eventId,
      input.organizationId,
      input.pageSize,
      input.cursor,
    ),
  );
  const hasMore = rowsWithLookahead.length > input.pageSize;
  const exposed = rowsWithLookahead.slice(0, input.pageSize);
  const last = exposed.at(-1);
  return {
    unlinked: exposed.map((row) => ({
      ...caseSummary(input.eventSlug, row),
      resolution: row.resolution,
    })),
    hasMore,
    nextUnqualifiedCursor:
      hasMore && last
        ? encodeSponsorCandidateCursor({
            updatedAt: last.updatedAt.toISOString(),
            id: last.id,
          })
        : null,
    cursor: input.cursor ? encodeSponsorCandidateCursor(input.cursor) : null,
    unqualifiedPageSize: input.pageSize,
  };
}

export function createSponsorshipWorkspaceReader(
  deps: SponsorshipWorkspaceReadDependencies,
) {
  return async function readSponsorshipWorkspace(
    eventSlug: string,
    input: SponsorPortfolioInput = {},
  ): Promise<SponsorshipWorkspaceDto | null> {
    const access = await deps.authorize(eventSlug);
    let observedDbOperations = 0;
    const dbOperation = async <T>(operation: () => Promise<T>): Promise<T> => {
      observedDbOperations += 1;
      if (observedDbOperations > SPONSOR_WORKSPACE_MAX_DB_OPERATIONS) {
        throw new Error(
          "Sponsorship workspace database operation ceiling exceeded",
        );
      }
      return operation();
    };

    const event = await dbOperation(() => deps.findEvent(eventSlug));
    if (!event) return null;
    const organization = await dbOperation(() => deps.findSiteOrganization());
    const pageSize = clampPageSize(input.pageSize);
    const unqualifiedPageSize = clampUnqualifiedPageSize(
      input.unqualifiedPageSize,
    );
    const portfolioCursor = decodeSponsorPortfolioCursor(input.portfolioCursor);
    const candidateCursor = decodeSponsorCandidateCursor(input.candidateCursor);
    const unqualifiedCursor = decodeSponsorCandidateCursor(
      input.unqualifiedCursor,
    );
    const portfolioWithLookahead = await dbOperation(() =>
      deps.findPortfolio(event.id, pageSize, portfolioCursor),
    );
    const hasMore = portfolioWithLookahead.length > pageSize;
    const portfolioRows = portfolioWithLookahead.slice(0, pageSize);
    const dealIds = portfolioRows.map((row) => row.id);

    const [tagsResult, tasksResult, supportResult, unqualifiedResult] =
      await Promise.allSettled([
        dealIds.length > 0
          ? dbOperation(() => deps.findTags(event.id, dealIds))
          : Promise.resolve([] as TagSourceRow[]),
        dealIds.length > 0
          ? dbOperation(() => deps.countOpenTasks(event.id, dealIds))
          : Promise.resolve([] as TaskCountSourceRow[]),
        loadSupport(deps, dbOperation, {
          eventId: event.id,
          eventSlug: event.slug,
          organizationId: organization?.id ?? null,
          candidateCursor,
        }),
        loadUnqualifiedSponsorCases(deps, dbOperation, {
          eventId: event.id,
          eventSlug: event.slug,
          organizationId: organization?.id ?? null,
          pageSize: unqualifiedPageSize,
          cursor: unqualifiedCursor,
        }),
      ]);

    const errors: SponsorshipWorkspaceProviderError[] = [];
    const tags =
      tagsResult.status === "fulfilled" ? mapTags(tagsResult.value) : null;
    if (!tags) errors.push(providerError("tags"));
    const tasks =
      tasksResult.status === "fulfilled"
        ? mapTaskCounts(tasksResult.value)
        : null;
    if (!tasks) errors.push(providerError("tasks"));
    const support =
      supportResult.status === "fulfilled" ? supportResult.value : null;
    const unqualified =
      unqualifiedResult.status === "fulfilled" ? unqualifiedResult.value : null;
    if (!support || !unqualified) errors.push(providerError("support"));

    const rows = portfolioRows.map((row): SponsorPortfolioRow => {
      const primary = row.sponsor.contacts[0];
      const cases = support?.casesByDealId.get(row.id) ?? [];
      return {
        id: row.id,
        kind: "EVENT_SPONSOR",
        companyName: row.sponsor.companyName,
        primaryContact: {
          name: primary?.name ?? row.sponsor.contactName ?? null,
          email: primary?.email ?? row.sponsor.contactEmail ?? null,
        },
        tierName: row.tier.name,
        stage: resolvePipelineStage(row),
        paid: row.paid,
        amountCents: row.pipelineAmountCents,
        expectedCloseAt: row.expectedCloseAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        href: buildSponsorDealHref(event.slug, row.id),
        tags: tags
          ? { status: "available", value: tags.get(row.id) ?? [] }
          : { status: "unavailable" },
        tasks: tasks
          ? {
              status: "available",
              value: { openCount: tasks.get(row.id) ?? 0 },
            }
          : { status: "unavailable" },
        conversation: support
          ? {
              status: "available",
              value: {
                openCaseCount: cases.length,
                latestCase: cases[0] ?? null,
                complete: !support.truncated,
              },
            }
          : { status: "unavailable" },
      };
    });

    const lastPortfolioRow = rows.at(-1);
    return {
      event: { ...event, ...access },
      portfolio: {
        rows,
        hasMore,
        nextPortfolioCursor:
          hasMore && lastPortfolioRow
            ? encodeCursor({
                createdAt: lastPortfolioRow.createdAt,
                id: lastPortfolioRow.id,
              })
            : null,
        cursor: portfolioCursor
          ? encodeSponsorPortfolioCursor(portfolioCursor)
          : null,
        pageSize,
      },
      supportCandidates: unqualified
        ? {
            status: "available",
            value: unqualified,
          }
        : { status: "unavailable" },
      supportCandidateScan: support
        ? {
            status: "available",
            value: {
              truncated: support.truncated,
              nextCandidateCursor: support.nextCandidateCursor,
              scanned: support.scanned,
            },
          }
        : { status: "unavailable" },
      providerErrors: errors,
      observedDbOperations,
    };
  };
}

const defaultDependencies: SponsorshipWorkspaceReadDependencies = {
  authorize: requireAdminOrDemoEvent,
  findEvent(eventSlug) {
    return prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, slug: true, name: true },
    });
  },
  findSiteOrganization() {
    return prisma.organization.findFirst({
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
  },
  findPortfolio(eventId, pageSize, cursor) {
    return prisma.eventSponsor.findMany({
      where: {
        eventId,
        ...sponsorPortfolioCursorPredicate(cursor),
      },
      select: {
        id: true,
        sponsorId: true,
        paid: true,
        pipelineStage: true,
        pipelineAmountCents: true,
        expectedCloseAt: true,
        createdAt: true,
        sponsor: {
          select: {
            companyName: true,
            contactName: true,
            contactEmail: true,
            contacts: {
              where: { isPrimary: true },
              take: 1,
              orderBy: { createdAt: "asc" },
              select: { name: true, email: true },
            },
          },
        },
        tier: { select: { name: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: pageSize + 1,
    });
  },
  findTags(eventId, dealIds) {
    return prisma.crmTagAssignment.findMany({
      where: {
        eventId,
        subjectId: { in: dealIds },
        OR: [
          { subjectKindKey: "event_sponsor" },
          legacySubjectKindFallbackWhere("EVENT_SPONSOR"),
        ],
      },
      select: { subjectId: true, tag: { select: { name: true } } },
    });
  },
  async countOpenTasks(eventId, dealIds) {
    const rows = await prisma.crmTask.groupBy({
      by: ["subjectId"],
      where: {
        eventId,
        subjectId: { in: dealIds },
        completedAt: null,
        OR: [
          { subjectKindKey: "event_sponsor" },
          legacySubjectKindFallbackWhere("EVENT_SPONSOR"),
        ],
      },
      _count: { _all: true },
    });
    return rows.map((row) => ({
      subjectId: row.subjectId,
      _count: { _all: row._count._all },
    }));
  },
  findSupportCandidates(eventId, cursor) {
    return prisma.supportCase.findMany({
      where: sponsorSupportCandidateWhere({ eventId, cursor }),
      select: {
        id: true,
        number: true,
        priority: true,
        subject: true,
        fromEmail: true,
        fromName: true,
        subjectKind: true,
        subjectKindKey: true,
        subjectId: true,
        updatedAt: true,
        queue: { select: { slug: true } },
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: SPONSOR_SUPPORT_CANDIDATE_LIMIT + 1,
    });
  },
  findSenderLinks(eventId, organizationId, emails) {
    return prisma.crmContactLink.findMany({
      where: {
        eventId,
        contact: { organizationId, email: { in: emails } },
        OR: [
          { subjectKindKey: "event_sponsor" },
          legacySubjectKindFallbackWhere("EVENT_SPONSOR"),
        ],
      },
      select: { subjectId: true, contact: { select: { email: true } } },
      take: SPONSOR_JOIN_CANDIDATE_LIMIT + 1,
    });
  },
  findCandidateDeals(eventId, dealIds, sponsorIds) {
    return prisma.eventSponsor.findMany({
      where: {
        eventId,
        OR: [
          ...(dealIds.length > 0 ? [{ id: { in: dealIds } }] : []),
          ...(sponsorIds.length > 0 ? [{ sponsorId: { in: sponsorIds } }] : []),
        ],
      },
      select: { id: true, sponsorId: true },
      take: SPONSOR_JOIN_CANDIDATE_LIMIT + 1,
    });
  },
  findUnqualifiedCases(eventId, organizationId, pageSize, cursor) {
    return prisma.$queryRaw<UnqualifiedSponsorCaseRow[]>(
      buildUnqualifiedSponsorCasesQuery({
        eventId,
        organizationId,
        pageSize,
        cursor,
      }),
    );
  },
};

export const readSponsorshipWorkspace =
  createSponsorshipWorkspaceReader(defaultDependencies);
