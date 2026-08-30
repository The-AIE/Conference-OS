/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import type {
  CrmDeliverableKind,
  CrmDeliverableStatus,
  CrmPipelineStage,
  OrgPartnerContactRole,
  SupportCaseMessageDirection,
} from "@prisma/client";
import { requireAdminOrDemoEvent } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { resolvePipelineStage } from "@/lib/crm/local-core";
import {
  SPONSOR_LINKED_CASE_DEFAULT_PAGE_SIZE,
  SPONSOR_LINKED_CASE_MAX_PAGE_SIZE,
  buildLinkedSponsorCasesQuery,
  buildSponsorSupportCaseHref,
  decodeSponsorCandidateCursor,
  encodeSponsorCandidateCursor,
  sponsorEventDealSubjectPredicates,
  type LinkedSponsorCaseRow,
  type ProviderValue,
  type SponsorCandidateCursor,
  type SponsorCaseSummary,
} from "@/lib/crm/sponsorship-workspace-read";

export const SPONSOR_MESSAGE_DEFAULT_PAGE_SIZE = 50;
export const SPONSOR_MESSAGE_MAX_PAGE_SIZE = 100;
export const SPONSOR_DEAL_PEOPLE_LIMIT = 50;
export const SPONSOR_DEAL_FULFILLMENT_LIMIT = 50;
export const SPONSOR_DEAL_CONTEXT_MAX_DB_OPERATIONS = 4;
export const SPONSOR_DEAL_CONVERSATION_MAX_DB_OPERATIONS = 4;
export const SPONSOR_DEAL_DETAIL_MAX_DB_OPERATIONS = 8;

type AccessMode = Awaited<ReturnType<typeof requireAdminOrDemoEvent>>;

export type SponsorDealDetailInput = {
  casePageSize?: number;
  caseCursor?: string | null;
  selectedCaseId?: string | readonly string[] | null;
  messagePageSize?: number;
  messageCursor?: string | null;
};

export type SponsorMessageCursor = {
  createdAt: string;
  id: string;
};

export type SponsorDealContactDto = {
  id: string | null;
  name: string | null;
  email: string;
  role: OrgPartnerContactRole | "DEAL_LINKED" | "LEGACY";
  scope: "company" | "deal";
  isPrimary: boolean;
  jobTitle: string | null;
};

export type SponsorDealNextTaskDto = {
  id: string;
  title: string;
  dueAt: string | null;
  createdAt: string;
};

export type SponsorDealFulfillmentItemDto = {
  id: string;
  name: string;
  description: string | null;
  kind: CrmDeliverableKind;
  status: CrmDeliverableStatus;
  dueAt: string | null;
  supportCaseHref: string | null;
};

export type SponsorDealMessageDto = {
  id: string;
  direction: SupportCaseMessageDirection;
  fromEmail: string;
  toEmails: string[];
  subject: string | null;
  bodyText: string | null;
  createdAt: string;
};

export type SponsorDealDetailProvider =
  | "people"
  | "tasks"
  | "fulfillment"
  | "support"
  | "messages";

export type SponsorDealDetailProviderError = {
  provider: SponsorDealDetailProvider;
  code: "PROVIDER_UNAVAILABLE";
  message: string;
};

type SponsorDealSelectionDenialReason =
  | "INVALID_SELECTED_CASE"
  | "MULTIPLE_SELECTED_CASES"
  | "NOT_IN_EXPOSED_CASE_PAGE";

export type SponsorDealSelection =
  | { status: "not_selected" }
  | {
      status: "denied";
      reason: SponsorDealSelectionDenialReason;
    }
  | { status: "unavailable" }
  | {
      status: "available";
      value: {
        supportCase: SponsorCaseSummary;
        messages: SponsorDealMessageDto[];
        hasMore: boolean;
        nextMessageCursor: string | null;
        cursor: string | null;
        messagePageSize: number;
      };
    };

export type SponsorDealDetailDto = {
  event: { id: string; slug: string; name: string } & AccessMode;
  deal: {
    id: string;
    kind: "EVENT_SPONSOR";
    sponsorId: string;
    companyName: string;
    website: string | null;
    tierName: string;
    stage: CrmPipelineStage;
    amountCents: number | null;
    expectedCloseAt: string | null;
    notes: string | null;
    createdAt: string;
  };
  dealContacts: ProviderValue<{
    contacts: SponsorDealContactDto[];
    truncated: boolean;
  }>;
  nextTask: ProviderValue<SponsorDealNextTaskDto | null>;
  fulfillment: ProviderValue<{
    items: SponsorDealFulfillmentItemDto[];
    truncated: boolean;
  }>;
  linkedCases: ProviderValue<{
    cases: SponsorCaseSummary[];
    hasMore: boolean;
    nextCaseCursor: string | null;
    cursor: string | null;
    casePageSize: number;
  }>;
  selectedConversation: SponsorDealSelection;
  providerErrors: SponsorDealDetailProviderError[];
  observedDbOperations: {
    dealContext: number;
    conversation: number;
    total: number;
  };
};

export type SponsorDealSourceRow = {
  id: string;
  sponsorId: string;
  paid: boolean;
  pipelineStage: CrmPipelineStage | null;
  pipelineAmountCents: number | null;
  expectedCloseAt: Date | null;
  notes: string | null;
  createdAt: Date;
  event: { id: string; slug: string; name: string };
  sponsor: {
    companyName: string;
    website: string | null;
  };
  tier: { name: string };
};

export type SponsorDealPeopleSource = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string;
  jobTitle: string | null;
  organizationId: string;
};

export type SponsorDealNextTaskSource = {
  id: string;
  title: string;
  dueAt: Date | null;
  createdAt: Date;
};

export type SponsorDealFulfillmentSource = {
  id: string;
  name: string;
  description: string | null;
  kind: CrmDeliverableKind;
  status: CrmDeliverableStatus;
  dueAt: Date | null;
  caseId: string | null;
};

export type SponsorDealMessageSource = {
  id: string;
  direction: SupportCaseMessageDirection;
  fromEmail: string;
  toEmails: string[];
  subject: string | null;
  bodyText: string | null;
  createdAt: Date;
};

export type SponsorshipDealDetailReadDependencies = {
  authorize(eventSlug: string): Promise<AccessMode>;
  findDeal(
    eventSlug: string,
    eventSponsorId: string,
  ): Promise<SponsorDealSourceRow | null>;
  findDealPeople(
    eventId: string,
    eventSponsorId: string,
  ): Promise<SponsorDealPeopleSource[]>;
  findNextTask(
    eventId: string,
    eventSponsorId: string,
  ): Promise<SponsorDealNextTaskSource | null>;
  findFulfillment(
    eventId: string,
    eventSponsorId: string,
  ): Promise<SponsorDealFulfillmentSource[]>;
  findSiteOrganization(): Promise<{ id: string } | null>;
  findLinkedCases(
    eventId: string,
    organizationId: string | null,
    eventSponsorId: string,
    pageSize: number,
    cursor: SponsorCandidateCursor | null,
  ): Promise<LinkedSponsorCaseRow[]>;
  findMessages(
    eventId: string,
    supportCaseId: string,
    pageSize: number,
    cursor: SponsorMessageCursor | null,
  ): Promise<SponsorDealMessageSource[]>;
};

function clampPageSize(
  value: number | undefined,
  defaultValue: number,
  maximum: number,
): number {
  if (value == null || !Number.isFinite(value)) return defaultValue;
  return Math.min(maximum, Math.max(1, Math.trunc(value)));
}

export function encodeSponsorMessageCursor(
  cursor: SponsorMessageCursor,
): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeSponsorMessageCursor(
  encoded: string | null | undefined,
): SponsorMessageCursor | null {
  if (!encoded || encoded.length > 1024) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const id = typeof parsed.id === "string" ? parsed.id.trim() : "";
    const rawCreatedAt = parsed.createdAt;
    if (!id || typeof rawCreatedAt !== "string") return null;
    const createdAt = new Date(rawCreatedAt);
    if (Number.isNaN(createdAt.getTime())) return null;
    return { id, createdAt: createdAt.toISOString() };
  } catch {
    return null;
  }
}

export function sponsorMessageCursorPredicate(
  cursor: SponsorMessageCursor | null,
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

function parseSelectedCaseId(
  selectedCaseId: SponsorDealDetailInput["selectedCaseId"],
):
  | { status: "not_selected" }
  | {
      status: "denied";
      reason: Exclude<
        SponsorDealSelectionDenialReason,
        "NOT_IN_EXPOSED_CASE_PAGE"
      >;
    }
  | { status: "selected"; id: string } {
  if (selectedCaseId == null) return { status: "not_selected" };
  if (typeof selectedCaseId !== "string") {
    return { status: "denied", reason: "MULTIPLE_SELECTED_CASES" };
  }
  const id = selectedCaseId.trim();
  if (!id || id.length > 191) {
    return { status: "denied", reason: "INVALID_SELECTED_CASE" };
  }
  return { status: "selected", id };
}

function caseSummary(
  eventSlug: string,
  row: LinkedSponsorCaseRow,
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

function providerError(
  provider: SponsorDealDetailProvider,
): SponsorDealDetailProviderError {
  return {
    provider,
    code: "PROVIDER_UNAVAILABLE",
    message: `${provider} data is temporarily unavailable`,
  };
}

export function createSponsorshipDealDetailReader(
  deps: SponsorshipDealDetailReadDependencies,
) {
  return async function readSponsorshipDealDetail(
    eventSlug: string,
    eventSponsorId: string,
    input: SponsorDealDetailInput = {},
  ): Promise<SponsorDealDetailDto | null> {
    const access = await deps.authorize(eventSlug);
    let dealContextOperations = 0;
    let conversationOperations = 0;

    const dbOperation = async <T>(
      category: "dealContext" | "conversation",
      operation: () => Promise<T>,
    ): Promise<T> => {
      if (category === "dealContext") dealContextOperations += 1;
      else conversationOperations += 1;
      if (
        dealContextOperations > SPONSOR_DEAL_CONTEXT_MAX_DB_OPERATIONS ||
        conversationOperations >
          SPONSOR_DEAL_CONVERSATION_MAX_DB_OPERATIONS ||
        dealContextOperations + conversationOperations >
          SPONSOR_DEAL_DETAIL_MAX_DB_OPERATIONS
      ) {
        throw new Error(
          "Sponsorship deal detail database operation ceiling exceeded",
        );
      }
      return operation();
    };

    const deal = await dbOperation("dealContext", () =>
      deps.findDeal(eventSlug, eventSponsorId),
    );
    if (!deal) return null;

    const [peopleResult, taskResult, fulfillmentResult] =
      await Promise.allSettled([
        dbOperation("dealContext", () =>
          deps.findDealPeople(deal.event.id, deal.id),
        ),
        dbOperation("dealContext", () =>
          deps.findNextTask(deal.event.id, deal.id),
        ),
        dbOperation("dealContext", () =>
          deps.findFulfillment(deal.event.id, deal.id),
        ),
      ]);

    const errors: SponsorDealDetailProviderError[] = [];
    const addError = (provider: SponsorDealDetailProvider) => {
      if (!errors.some((error) => error.provider === provider)) {
        errors.push(providerError(provider));
      }
    };

    const people =
      peopleResult.status === "fulfilled" ? peopleResult.value : null;
    if (peopleResult.status === "rejected") addError("people");

    const task = taskResult.status === "fulfilled" ? taskResult.value : null;
    if (taskResult.status === "rejected") addError("tasks");

    const fulfillmentRows =
      fulfillmentResult.status === "fulfilled" ? fulfillmentResult.value : null;
    if (fulfillmentResult.status === "rejected") addError("fulfillment");

    const casePageSize = clampPageSize(
      input.casePageSize,
      SPONSOR_LINKED_CASE_DEFAULT_PAGE_SIZE,
      SPONSOR_LINKED_CASE_MAX_PAGE_SIZE,
    );
    const caseCursor = decodeSponsorCandidateCursor(input.caseCursor);
    const selection = parseSelectedCaseId(input.selectedCaseId);

    let linkedCases: SponsorDealDetailDto["linkedCases"];
    let selectedConversation: SponsorDealSelection =
      selection.status === "not_selected"
        ? { status: "not_selected" }
        : selection.status === "denied"
          ? selection
          : { status: "unavailable" };

    let organization: { id: string } | null;
    try {
      organization = await dbOperation("conversation", () =>
        deps.findSiteOrganization(),
      );
    } catch {
      organization = null;
      linkedCases = { status: "unavailable" };
      addError("support");
    }

    if (errors.some((error) => error.provider === "support")) {
      linkedCases = { status: "unavailable" };
    } else {
      try {
        const caseRowsWithLookahead = await dbOperation("conversation", () =>
          deps.findLinkedCases(
            deal.event.id,
            organization?.id ?? null,
            deal.id,
            casePageSize,
            caseCursor,
          ),
        );
        const hasMore = caseRowsWithLookahead.length > casePageSize;
        const exposedRows = caseRowsWithLookahead.slice(0, casePageSize);
        const cases = exposedRows.map((row) => caseSummary(deal.event.slug, row));
        const lastCase = exposedRows.at(-1);
        linkedCases = {
          status: "available",
          value: {
            cases,
            hasMore,
            nextCaseCursor:
              hasMore && lastCase
                ? encodeSponsorCandidateCursor({
                    updatedAt: lastCase.updatedAt.toISOString(),
                    id: lastCase.id,
                  })
                : null,
            cursor: caseCursor
              ? encodeSponsorCandidateCursor(caseCursor)
              : null,
            casePageSize,
          },
        };

        if (selection.status === "selected") {
          const selectedCase = cases.find(
            (supportCase) => supportCase.id === selection.id,
          );
          if (!selectedCase) {
            selectedConversation = {
              status: "denied",
              reason: "NOT_IN_EXPOSED_CASE_PAGE",
            };
          } else {
            const messagePageSize = clampPageSize(
              input.messagePageSize,
              SPONSOR_MESSAGE_DEFAULT_PAGE_SIZE,
              SPONSOR_MESSAGE_MAX_PAGE_SIZE,
            );
            const messageCursor = decodeSponsorMessageCursor(
              input.messageCursor,
            );
            try {
              const messageRowsWithLookahead = await dbOperation(
                "conversation",
                () =>
                  deps.findMessages(
                    deal.event.id,
                    selectedCase.id,
                    messagePageSize,
                    messageCursor,
                  ),
              );
              const messagesHaveMore =
                messageRowsWithLookahead.length > messagePageSize;
              const exposedMessages = messageRowsWithLookahead.slice(
                0,
                messagePageSize,
              );
              const lastMessage = exposedMessages.at(-1);
              selectedConversation = {
                status: "available",
                value: {
                  supportCase: selectedCase,
                  messages: exposedMessages.map((message) => ({
                    id: message.id,
                    direction: message.direction,
                    fromEmail: message.fromEmail,
                    toEmails: message.toEmails,
                    subject: message.subject,
                    bodyText: message.bodyText,
                    createdAt: message.createdAt.toISOString(),
                  })),
                  hasMore: messagesHaveMore,
                  nextMessageCursor:
                    messagesHaveMore && lastMessage
                      ? encodeSponsorMessageCursor({
                          createdAt: lastMessage.createdAt.toISOString(),
                          id: lastMessage.id,
                        })
                      : null,
                  cursor: messageCursor
                    ? encodeSponsorMessageCursor(messageCursor)
                    : null,
                  messagePageSize,
                },
              };
            } catch {
              selectedConversation = { status: "unavailable" };
              addError("messages");
            }
          }
        }
      } catch {
        linkedCases = { status: "unavailable" };
        if (selection.status === "selected") {
          selectedConversation = { status: "unavailable" };
        }
        addError("support");
      }
    }

    const dealPeople = people ?? [];
    return {
      event: { ...deal.event, ...access },
      deal: {
        id: deal.id,
        kind: "EVENT_SPONSOR",
        sponsorId: deal.sponsorId,
        companyName: deal.sponsor.companyName,
        website: deal.sponsor.website,
        tierName: deal.tier.name,
        stage: resolvePipelineStage(deal),
        amountCents: deal.pipelineAmountCents,
        expectedCloseAt: deal.expectedCloseAt?.toISOString() ?? null,
        notes: deal.notes,
        createdAt: deal.createdAt.toISOString(),
      },
      dealContacts:
        peopleResult.status === "fulfilled"
          ? {
              status: "available",
              value: {
                contacts: dealPeople
                  .slice(0, SPONSOR_DEAL_PEOPLE_LIMIT)
                  .map((contact) => ({
                    id: contact.id,
                    name:
                      [contact.firstName, contact.lastName]
                        .filter(Boolean)
                        .join(" ") || null,
                    email: contact.email,
                    role: "DEAL_LINKED" as const,
                    scope: "deal" as const,
                    isPrimary: false,
                    jobTitle: contact.jobTitle,
                  })),
                truncated: dealPeople.length > SPONSOR_DEAL_PEOPLE_LIMIT,
              },
            }
          : { status: "unavailable" },
      nextTask:
        taskResult.status === "fulfilled"
          ? {
              status: "available",
              value: task
                ? {
                    id: task.id,
                    title: task.title,
                    dueAt: task.dueAt?.toISOString() ?? null,
                    createdAt: task.createdAt.toISOString(),
                  }
                : null,
            }
          : { status: "unavailable" },
      fulfillment:
        fulfillmentRows
          ? {
              status: "available",
              value: {
                items: fulfillmentRows
                  .slice(0, SPONSOR_DEAL_FULFILLMENT_LIMIT)
                  .map((item) => ({
                    id: item.id,
                    name: item.name,
                    description: item.description,
                    kind: item.kind,
                    status: item.status,
                    dueAt: item.dueAt?.toISOString() ?? null,
                    supportCaseHref: item.caseId
                      ? buildSponsorSupportCaseHref(
                          deal.event.slug,
                          item.caseId,
                        )
                      : null,
                  })),
                truncated:
                  fulfillmentRows.length > SPONSOR_DEAL_FULFILLMENT_LIMIT,
              },
            }
          : { status: "unavailable" },
      linkedCases,
      selectedConversation,
      providerErrors: errors,
      observedDbOperations: {
        dealContext: dealContextOperations,
        conversation: conversationOperations,
        total: dealContextOperations + conversationOperations,
      },
    };
  };
}

const defaultDependencies: SponsorshipDealDetailReadDependencies = {
  authorize: requireAdminOrDemoEvent,
  findDeal(eventSlug, eventSponsorId) {
    return prisma.eventSponsor.findFirst({
      where: { id: eventSponsorId, event: { slug: eventSlug } },
      select: {
        id: true,
        sponsorId: true,
        paid: true,
        pipelineStage: true,
        pipelineAmountCents: true,
        expectedCloseAt: true,
        notes: true,
        createdAt: true,
        event: { select: { id: true, slug: true, name: true } },
        sponsor: {
          select: {
            companyName: true,
            website: true,
          },
        },
        tier: { select: { name: true } },
      },
    });
  },
  findDealPeople(eventId, eventSponsorId) {
    return prisma.crmContact.findMany({
      where: {
        links: {
          some: {
            eventId,
            OR: [...sponsorEventDealSubjectPredicates(eventSponsorId)],
          },
        },
      },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
      take: SPONSOR_DEAL_PEOPLE_LIMIT + 1,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        jobTitle: true,
        organizationId: true,
      },
    });
  },
  findNextTask(eventId, eventSponsorId) {
    return prisma.crmTask.findFirst({
      where: {
        eventId,
        completedAt: null,
        OR: [...sponsorEventDealSubjectPredicates(eventSponsorId)],
      },
      orderBy: [
        { dueAt: { sort: "asc", nulls: "last" } },
        { createdAt: "asc" },
        { id: "asc" },
      ],
      select: { id: true, title: true, dueAt: true, createdAt: true },
    });
  },
  findFulfillment(eventId, eventSponsorId) {
    return prisma.crmDeliverable.findMany({
      where: {
        eventId,
        OR: [...sponsorEventDealSubjectPredicates(eventSponsorId)],
      },
      orderBy: [{ status: "asc" }, { dueAt: "asc" }, { id: "asc" }],
      take: SPONSOR_DEAL_FULFILLMENT_LIMIT + 1,
      select: {
        id: true,
        name: true,
        description: true,
        kind: true,
        status: true,
        dueAt: true,
        caseId: true,
      },
    });
  },
  findSiteOrganization() {
    return prisma.organization.findFirst({
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
  },
  findLinkedCases(
    eventId,
    organizationId,
    eventSponsorId,
    pageSize,
    cursor,
  ) {
    return prisma.$queryRaw<LinkedSponsorCaseRow[]>(
      buildLinkedSponsorCasesQuery({
        eventId,
        organizationId,
        eventSponsorId,
        pageSize,
        cursor,
      }),
    );
  },
  findMessages(eventId, supportCaseId, pageSize, cursor) {
    return prisma.supportCaseMessage.findMany({
      where: {
        caseId: supportCaseId,
        case: { eventId },
        ...sponsorMessageCursorPredicate(cursor),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: pageSize + 1,
      select: {
        id: true,
        direction: true,
        fromEmail: true,
        toEmails: true,
        subject: true,
        bodyText: true,
        createdAt: true,
      },
    });
  },
};

export const readSponsorshipDealDetail =
  createSponsorshipDealDetailReader(defaultDependencies);
