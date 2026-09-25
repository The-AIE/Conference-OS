/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * MCP legal / policy tools (#2084).
 *
 * Event policies are plain text (public pages use whitespace-pre-wrap).
 * OrganizationLegalDocument bodies are markdown. Neither tool deletes rows
 * or versions OrganizationLegalDocument — acceptance snapshots stay in
 * TermsAcceptance.
 *
 * dryRun defaults on. Only boolean false or the string "false" commits.
 * confirm=true is not a bypass (and is rejected as an unknown parameter).
 *
 * Org-wide tools are event-tier plus legal:write, with noEventTarget so a
 * system-wide principal needs no eventId. An event-scoped principal is
 * refused by the router before the handler. Organization id always comes
 * from the singleton row, never from a parameter. A passed eventId is
 * ignored so a dummy id cannot become the target.
 *
 * Whitespace-only built-in policy strings are stored as null. That is
 * stricter than the organizer UI's `value || null`, which keeps a
 * whitespace-only string because it is truthy.
 *
 * OAuth access tokens minted before legal:write keep their old scopes until
 * the client re-authorizes (at most 24h). This module does not rewrite them.
 *
 * revalidatePath is the same call the organizer actions make. Public policy
 * and legal routes are force-dynamic, so that call is not evidence the live
 * page changed.
 */

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { prisma } from "./db";
import {
  formatEffectiveDateIso,
  LEGAL_DOC_META,
  type LegalDocumentFormInput,
} from "./legal-documents";
import {
  legalDocumentFieldIssue,
  prepareLegalDocumentWrite,
} from "./legal-document-write";
import {
  getFeaturedEventRefundDeadlineLabel,
  listLegalDocumentsForAdmin,
} from "./legal-documents-db";
import {
  MCP_SCOPE_LEGAL_WRITE,
  mcpAuditActor,
  type McpAuthContext,
  type McpToolTier,
} from "./mcp-acl";
import { type McpInputSchema } from "./mcp-tools/_shared";
import { getOrCreateOrganization, getOrganization } from "./organization";

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) => Promise<unknown>;

export interface McpPolicyToolFragment {
  name: string;
  description: string;
  inputSchema: McpInputSchema;
  behaviorSummary: string;
  tier: McpToolTier;
  write: boolean;
  requiredScopes?: readonly string[];
  /** Event-tier role, no event target. Wired into ToolDescriptor.noEventTarget. */
  noEventTarget?: boolean;
  handler: ToolHandler;
}

const BUILT_IN_POLICY_FIELDS = [
  "termsOfService",
  "codeOfConduct",
  "refundPolicy",
  "privacyPolicy",
  "photoPolicy",
  "accessibilityPolicy",
] as const;

type BuiltInField = (typeof BUILT_IN_POLICY_FIELDS)[number];

const WRITE_SCOPES = [MCP_SCOPE_LEGAL_WRITE] as const;

const DRY_RUN_PROP = {
  dryRun: {
    type: "boolean" as const,
    description:
      "Default true. Preview only — no database write and no AuditLog row. Pass boolean dryRun:false to commit. confirm=true does not commit.",
  },
};

const EVENT_ID_PROP = {
  eventId: {
    type: "string" as const,
    description: "Event id (not the slug). Inherited from an event-scoped key.",
  },
};

/**
 * Only an explicit false commits. Mirrors expenseWriteIsDryRun, including
 * the string "false" that JSON-RPC clients sometimes send. Any other value,
 * including omitted and confirm=true, stays a dry run.
 */
export function legalWriteIsDryRun(params: Record<string, unknown>): boolean {
  if (params.dryRun === false || params.dryRun === "false") return false;
  return true;
}

function rejectUnknownParams(
  params: Record<string, unknown>,
  allowed: readonly string[]
): void {
  const allow = new Set<string>(allowed);
  const unknown = Object.keys(params).filter((key) => !allow.has(key));
  if (unknown.length > 0) {
    throw new Error(`Unknown parameter: ${unknown.sort().join(", ")}`);
  }
}

function requireAuthorizedEventId(eventId: string | null): string {
  if (typeof eventId !== "string" || eventId.length === 0) {
    throw new Error(
      "eventId is required — use an event-scoped key or pass eventId (system-wide keys only)"
    );
  }
  return eventId;
}

function assertSystemWidePrincipal(ctx: McpAuthContext): void {
  if (ctx.eventId !== null) {
    throw new Error(
      "This tool is organization-wide and refuses event-scoped principals. Use a system-wide key (eventId null)."
    );
  }
}

function normalizeBuiltIn(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string or null`);
  }
  if (value.trim() === "") return null;
  return value;
}

function readBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${field} must be a boolean`);
  }
  return value;
}

function readInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${field} must be an integer`);
  }
  return value;
}

function readPresentString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string`);
  }
  if (value.trim() === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

type PolicyRow = {
  id: string;
  eventId: string;
  title: string;
  body: string;
  isPublished: boolean;
  displayOrder: number;
};

function policySnapshot(row: Pick<PolicyRow, "title" | "body" | "isPublished" | "displayOrder">) {
  return {
    title: row.title,
    body: row.body,
    isPublished: row.isPublished,
    displayOrder: row.displayOrder,
  };
}

async function loadEventForPolicies(eventId: string) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      termsOfService: true,
      codeOfConduct: true,
      refundPolicy: true,
      privacyPolicy: true,
      photoPolicy: true,
      accessibilityPolicy: true,
      customPolicies: {
        orderBy: { displayOrder: "asc" },
        select: {
          id: true,
          title: true,
          body: true,
          isPublished: true,
          displayOrder: true,
        },
      },
    },
  });
  if (!event) throw new Error("Event not found");
  return event;
}

function revalidateOrganizerSettings(slug: string): void {
  revalidatePath(`/organizer/events/${slug}/settings`);
}

/**
 * Audit row committed in the same transaction as the entity write.
 * A failure here rejects the callback, so PostgreSQL rolls the change back.
 * Uses mcpAuditActor — not the root-client audit helper, which would
 * autocommit on another connection.
 */
async function writeAuditInTransaction(
  tx: Prisma.TransactionClient,
  ctx: McpAuthContext,
  action: string,
  entityType: string,
  entityId: string,
  diff: Record<string, unknown>
): Promise<void> {
  const actor = mcpAuditActor(ctx);
  await tx.auditLog.create({
    data: {
      actorType: actor.actorType,
      actorId: actor.actorId,
      action,
      entityType,
      entityId,
      diff: {
        ...diff,
        principalType: ctx.principalType ?? "API_KEY",
      } as Prisma.InputJsonValue,
    },
  });
}

/**
 * Serialize one (eventId, title) lookup/create decision.
 *
 * PostgreSQL's default Read Committed isolation lets two transactions both
 * observe zero matching rows before either insert commits, and EventPolicy
 * has no (eventId, title) uniqueness constraint. This transaction-scoped
 * advisory lock is what closes that race. True concurrency safety rests on
 * the database lock, not on the unit test — the test only asserts the lock
 * call is issued inside the transaction before the re-count.
 */
async function lockCustomPolicyTitle(
  tx: Prisma.TransactionClient,
  eventId: string,
  title: string
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${eventId} || ':' || ${title}, 0))`;
}

export async function listEventPolicies(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  authorizedEventId: string | null
): Promise<unknown> {
  rejectUnknownParams(params, ["eventId"]);
  const eventId = requireAuthorizedEventId(authorizedEventId);
  const event = await loadEventForPolicies(eventId);
  return {
    eventId: event.id,
    slug: event.slug,
    builtIn: {
      termsOfService: event.termsOfService,
      codeOfConduct: event.codeOfConduct,
      refundPolicy: event.refundPolicy,
      privacyPolicy: event.privacyPolicy,
      photoPolicy: event.photoPolicy,
      accessibilityPolicy: event.accessibilityPolicy,
    },
    customPolicies: event.customPolicies,
  };
}

export async function updateEventPolicies(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  authorizedEventId: string | null
): Promise<unknown> {
  rejectUnknownParams(params, ["eventId", "dryRun", ...BUILT_IN_POLICY_FIELDS]);
  const eventId = requireAuthorizedEventId(authorizedEventId);
  const present = BUILT_IN_POLICY_FIELDS.filter((field) => field in params);
  if (present.length === 0) {
    throw new Error("No built-in policy fields provided");
  }
  const normalized = {} as Record<BuiltInField, string | null>;
  for (const field of present) {
    normalized[field] = normalizeBuiltIn(params[field], field);
  }

  const event = await loadEventForPolicies(eventId);
  const changes: Record<string, { before: string | null; after: string | null }> = {};
  const data: Partial<Record<BuiltInField, string | null>> = {};
  for (const field of present) {
    const after = normalized[field];
    const before = event[field];
    if (before === after) continue;
    changes[field] = { before, after };
    data[field] = after;
  }

  const dryRun = legalWriteIsDryRun(params);
  if (dryRun || Object.keys(data).length === 0) {
    return { ok: true, dryRun, eventId: event.id, changes };
  }

  const before = Object.fromEntries(
    Object.entries(changes).map(([field, change]) => [field, change.before])
  );
  const after = Object.fromEntries(
    Object.entries(changes).map(([field, change]) => [field, change.after])
  );
  await prisma.$transaction(async (tx) => {
    await tx.event.update({
      where: { id: event.id },
      data,
    });
    await writeAuditInTransaction(tx, ctx, "MCP_UPDATE_EVENT_POLICIES", "event", event.id, {
      before,
      after,
    });
  });
  revalidateOrganizerSettings(event.slug);
  return { ok: true, dryRun: false, eventId: event.id, changes };
}

type CustomInput = {
  id?: string;
  title?: string;
  body?: string;
  isPublished?: boolean;
  displayOrder?: number;
};

function parseCustomInput(params: Record<string, unknown>): CustomInput {
  const input: CustomInput = {};
  if ("id" in params) {
    if (typeof params.id !== "string" || params.id.trim() === "") {
      throw new Error("id must be a non-empty string");
    }
    input.id = params.id;
  }
  if ("title" in params) input.title = readPresentString(params.title, "title");
  if ("body" in params) input.body = readPresentString(params.body, "body");
  if ("isPublished" in params) {
    input.isPublished = readBoolean(params.isPublished, "isPublished");
  }
  if ("displayOrder" in params) {
    input.displayOrder = readInteger(params.displayOrder, "displayOrder");
  }
  return input;
}

function customChanges(
  current: PolicyRow | null,
  input: CustomInput
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (input.title !== undefined && input.title !== current?.title) data.title = input.title;
  if (input.body !== undefined && input.body !== current?.body) data.body = input.body;
  if (input.isPublished !== undefined && input.isPublished !== current?.isPublished) {
    data.isPublished = input.isPublished;
  }
  if (input.displayOrder !== undefined && input.displayOrder !== current?.displayOrder) {
    data.displayOrder = input.displayOrder;
  }
  return data;
}

function mergedPolicy(
  current: PolicyRow | null,
  input: CustomInput
): {
  title: string;
  body: string;
  isPublished: boolean;
  displayOrder: number;
} {
  if (!current) {
    if (input.title === undefined || input.body === undefined || input.isPublished === undefined) {
      throw new Error("Creating a custom policy requires title, body, and isPublished");
    }
    return {
      title: input.title,
      body: input.body,
      isPublished: input.isPublished,
      displayOrder: input.displayOrder ?? 0,
    };
  }
  return {
    title: input.title ?? current.title,
    body: input.body ?? current.body,
    isPublished: input.isPublished ?? current.isPublished,
    displayOrder: input.displayOrder ?? current.displayOrder,
  };
}

export async function upsertEventCustomPolicy(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  authorizedEventId: string | null
): Promise<unknown> {
  rejectUnknownParams(params, [
    "eventId",
    "dryRun",
    "id",
    "title",
    "body",
    "isPublished",
    "displayOrder",
  ]);
  const eventId = requireAuthorizedEventId(authorizedEventId);
  const input = parseCustomInput(params);
  if (!input.id && input.title === undefined) {
    throw new Error("title is required when id is omitted");
  }
  const dryRun = legalWriteIsDryRun(params);
  const event = await loadEventForPolicies(eventId);

  if (input.id) {
    const policyId = input.id;
    const existing = await prisma.eventPolicy.findUnique({ where: { id: policyId } });
    if (!existing || existing.eventId !== event.id) {
      throw new Error("Custom policy not found for this event.");
    }
    const data = customChanges(existing, input);
    const after = mergedPolicy(existing, input);
    if (dryRun || Object.keys(data).length === 0) {
      return {
        ok: true,
        dryRun,
        eventId: event.id,
        action: Object.keys(data).length === 0 ? "unchanged" : "update",
        id: existing.id,
        before: policySnapshot(existing),
        after,
      };
    }
    const saved = await prisma.$transaction(async (tx) => {
      // Lock before the reread. The first read's title can go stale inside
      // this transaction: a concurrent rename makes the write include
      // input.title even when that string matched the pre-transaction row.
      // Skipping the lock in that case lets a create of the same title commit
      // first. Advisory locks only work when every writer takes them.
      if (input.title !== undefined) {
        await lockCustomPolicyTitle(tx, event.id, input.title);
      }
      const again = await tx.eventPolicy.findUnique({ where: { id: policyId } });
      if (!again || again.eventId !== event.id) {
        throw new Error("Custom policy not found for this event.");
      }
      const live = customChanges(again, input);
      if (Object.keys(live).length === 0) return { row: again, wrote: false as const };
      if (typeof live.title === "string") {
        const clash = await tx.eventPolicy.findMany({
          where: { eventId: event.id, title: live.title },
        });
        if (clash.length > 0) {
          throw new Error(
            "Concurrent custom-policy change for this title; refused with no write."
          );
        }
      }
      const row = await tx.eventPolicy.update({ where: { id: again.id }, data: live });
      await writeAuditInTransaction(
        tx,
        ctx,
        "MCP_UPSERT_EVENT_CUSTOM_POLICY",
        "event_policy",
        row.id,
        {
          eventId: event.id,
          before: policySnapshot(again),
          after: policySnapshot(row),
        }
      );
      return { row, wrote: true as const, before: again };
    });
    if (!saved.wrote) {
      return {
        ok: true,
        dryRun: false,
        eventId: event.id,
        action: "unchanged",
        id: saved.row.id,
        before: policySnapshot(saved.row),
        after: policySnapshot(saved.row),
      };
    }
    revalidateOrganizerSettings(event.slug);
    return {
      ok: true,
      dryRun: false,
      eventId: event.id,
      action: "update",
      id: saved.row.id,
      before: policySnapshot(saved.before),
      after: policySnapshot(saved.row),
    };
  }

  const title = input.title as string;
  const matches = await prisma.eventPolicy.findMany({
    where: { eventId: event.id, title },
  });
  if (matches.length >= 2) {
    throw new Error(
      "Multiple custom policies share this exact title; pass id. No write."
    );
  }
  const current = matches[0] ?? null;
  if (!current) mergedPolicy(null, input);
  const after = mergedPolicy(current, input);
  const data = current ? customChanges(current, input) : {
    title: after.title,
    body: after.body,
    isPublished: after.isPublished,
    displayOrder: after.displayOrder,
  };
  if (dryRun || (current && Object.keys(data).length === 0)) {
    return {
      ok: true,
      dryRun,
      eventId: event.id,
      action: current ? (Object.keys(data).length === 0 ? "unchanged" : "update") : "create",
      id: current?.id ?? null,
      before: current ? policySnapshot(current) : null,
      after,
    };
  }

  const saved: {
    wrote: boolean;
    row: PolicyRow;
    before: PolicyRow | null;
  } = await prisma.$transaction(async (tx) => {
    await lockCustomPolicyTitle(tx, event.id, title);
    const again = await tx.eventPolicy.findMany({
      where: { eventId: event.id, title },
    });
    if (again.length !== matches.length || again.length >= 2) {
      throw new Error(
        "Concurrent custom-policy change for this title; refused with no write."
      );
    }
    if (again.length === 0) {
      const created = mergedPolicy(null, input);
      const row = await tx.eventPolicy.create({
        data: { eventId: event.id, ...created },
      });
      await writeAuditInTransaction(
        tx,
        ctx,
        "MCP_UPSERT_EVENT_CUSTOM_POLICY",
        "event_policy",
        row.id,
        {
          eventId: event.id,
          before: null,
          after: policySnapshot(row),
        }
      );
      return { row, wrote: true, before: null };
    }
    const row = again[0]!;
    const live = customChanges(row, input);
    if (Object.keys(live).length === 0) {
      return { row, wrote: false, before: row };
    }
    const updated = await tx.eventPolicy.update({ where: { id: row.id }, data: live });
    await writeAuditInTransaction(
      tx,
      ctx,
      "MCP_UPSERT_EVENT_CUSTOM_POLICY",
      "event_policy",
      updated.id,
      {
        eventId: event.id,
        before: policySnapshot(row),
        after: policySnapshot(updated),
      }
    );
    return { row: updated, wrote: true, before: row };
  });

  if (!saved.wrote) {
    return {
      ok: true,
      dryRun: false,
      eventId: event.id,
      action: "unchanged",
      id: saved.row.id,
      before: policySnapshot(saved.before ?? saved.row),
      after: policySnapshot(saved.row),
    };
  }
  revalidateOrganizerSettings(event.slug);
  return {
    ok: true,
    dryRun: false,
    eventId: event.id,
    action: saved.before ? "update" : "create",
    id: saved.row.id,
    before: saved.before ? policySnapshot(saved.before) : null,
    after: policySnapshot(saved.row),
  };
}

function assertLegalParamTypes(params: Record<string, unknown>): LegalDocumentFormInput {
  if (typeof params.docType !== "string") throw new Error("docType must be a string");
  if (typeof params.title !== "string") throw new Error("title must be a string");
  if (typeof params.body !== "string") throw new Error("body must be a string");
  if (typeof params.isPublished !== "boolean") {
    throw new Error("isPublished must be a boolean");
  }
  let effectiveDate: string | null;
  if (!("effectiveDate" in params) || params.effectiveDate === null || params.effectiveDate === "") {
    effectiveDate = null;
  } else if (typeof params.effectiveDate === "string") {
    effectiveDate = params.effectiveDate;
  } else {
    throw new Error("effectiveDate must be a YYYY-MM-DD string or null");
  }
  return {
    docType: params.docType,
    title: params.title,
    body: params.body,
    effectiveDate,
    isPublished: params.isPublished,
  };
}

type LegalSnapshot = {
  title: string;
  body: string;
  isPublished: boolean;
  effectiveDate: string | null;
};

function legalSnapshot(row: {
  title: string;
  body: string;
  isPublished: boolean;
  effectiveDate: Date | null;
}): LegalSnapshot {
  return {
    title: row.title,
    body: row.body,
    isPublished: row.isPublished,
    effectiveDate: formatEffectiveDateIso(row.effectiveDate),
  };
}

function sameLegal(
  existing: {
    title: string;
    body: string;
    isPublished: boolean;
    effectiveDate: Date | null;
  },
  plan: { title: string; body: string; isPublished: boolean; effectiveDate: Date | null }
): boolean {
  const sameDate =
    (existing.effectiveDate == null && plan.effectiveDate == null) ||
    (existing.effectiveDate != null &&
      plan.effectiveDate != null &&
      existing.effectiveDate.getTime() === plan.effectiveDate.getTime());
  return (
    existing.title === plan.title &&
    existing.body === plan.body &&
    existing.isPublished === plan.isPublished &&
    sameDate
  );
}

export async function listLegalDocuments(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _authorizedEventId: string | null
): Promise<unknown> {
  // eventId is accepted and ignored. A system-wide client that always sends
  // one must not be refused, and the value is never a target.
  rejectUnknownParams(params, ["eventId"]);
  assertSystemWidePrincipal(ctx);
  const items = await listLegalDocumentsFromAdmin();
  return { documents: items };
}

async function listLegalDocumentsFromAdmin() {
  const items = await listLegalDocumentsForAdmin();
  return items.map((item) => ({
    docType: item.docType,
    path: item.path,
    defaultTitle: item.defaultTitle,
    shortLabel: item.shortLabel,
    document: item.document
      ? {
          id: item.document.id,
          title: item.document.title,
          body: item.document.body,
          isPublished: item.document.isPublished,
          effectiveDate: formatEffectiveDateIso(item.document.effectiveDate),
        }
      : null,
  }));
}

export async function upsertLegalDocument(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _authorizedEventId: string | null
): Promise<unknown> {
  rejectUnknownParams(params, [
    "eventId",
    "dryRun",
    "docType",
    "title",
    "body",
    "effectiveDate",
    "isPublished",
  ]);
  assertSystemWidePrincipal(ctx);
  const form = assertLegalParamTypes(params);
  const fieldIssue = legalDocumentFieldIssue(form);
  if (fieldIssue) {
    throw new Error(`${fieldIssue.field}: ${fieldIssue.message}`);
  }
  const label = form.isPublished ? await getFeaturedEventRefundDeadlineLabel() : null;
  const prepared = prepareLegalDocumentWrite(form, label);
  if (!prepared.ok) {
    throw new Error(`${prepared.issue.field}: ${prepared.issue.message}`);
  }
  const plan = prepared.plan;
  const dryRun = legalWriteIsDryRun(params);
  const after: LegalSnapshot = {
    title: plan.title,
    body: plan.body,
    isPublished: plan.isPublished,
    effectiveDate: formatEffectiveDateIso(plan.effectiveDate),
  };

  let organization = await getOrganization();
  if (!organization) {
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        wouldCreateOrganization: true,
        organizationId: null,
        docType: plan.docType,
        before: null,
        after,
        unchanged: false,
      };
    }
    organization = await getOrCreateOrganization();
  }

  const existing = await prisma.organizationLegalDocument.findUnique({
    where: {
      organizationId_docType: {
        organizationId: organization.id,
        docType: plan.docType,
      },
    },
  });
  const unchanged = existing ? sameLegal(existing, plan) : false;
  if (dryRun || unchanged) {
    return {
      ok: true,
      dryRun,
      wouldCreateOrganization: false,
      organizationId: organization.id,
      docType: plan.docType,
      before: existing ? legalSnapshot(existing) : null,
      after,
      unchanged,
    };
  }

  const organizationId = organization.id;
  const saved = await prisma.$transaction(async (tx) => {
    const row = await tx.organizationLegalDocument.upsert({
      where: {
        organizationId_docType: {
          organizationId,
          docType: plan.docType,
        },
      },
      create: {
        organizationId,
        docType: plan.docType,
        title: plan.title,
        body: plan.body,
        effectiveDate: plan.effectiveDate,
        isPublished: plan.isPublished,
      },
      update: {
        title: plan.title,
        body: plan.body,
        effectiveDate: plan.effectiveDate,
        isPublished: plan.isPublished,
      },
    });
    await writeAuditInTransaction(
      tx,
      ctx,
      "MCP_UPSERT_LEGAL_DOCUMENT",
      "organization_legal_document",
      row.id,
      {
        organizationId,
        docType: plan.docType,
        before: existing ? legalSnapshot(existing) : null,
        after: legalSnapshot(row),
      }
    );
    return row;
  });
  revalidatePath(LEGAL_DOC_META[plan.docType].path);
  revalidatePath("/organizer/legal");
  return {
    ok: true,
    dryRun: false,
    wouldCreateOrganization: false,
    organizationId: organization.id,
    docType: plan.docType,
    id: saved.id,
    before: existing ? legalSnapshot(existing) : null,
    after: legalSnapshot(saved),
    unchanged: false,
  };
}

const PLAIN_TEXT =
  "Built-in and custom policy bodies are plain text rendered with whitespace-pre-wrap, not markdown.";

const TOKEN_LAG =
  "OAuth tokens minted before legal:write keep their previous scopes until the client re-authorizes (at most 24 hours).";

export const MCP_POLICY_TOOLS: readonly McpPolicyToolFragment[] = [
  {
    name: "list_event_policies",
    description:
      "List one event's six built-in policy fields and every custom EventPolicy row, including unpublished drafts. " +
      PLAIN_TEXT +
      " Pass the event id, not the slug. Requires Event Administrator. Does not require legal:write. Does not delete policies.",
    inputSchema: {
      type: "object",
      properties: { ...EVENT_ID_PROP },
      required: ["eventId"],
    },
    behaviorSummary:
      "Returns the six built-in fields plus every EventPolicy row for the authorized event id, including unpublished rows. Missing event is Event not found. " +
      PLAIN_TEXT,
    tier: "event",
    write: false,
    handler: listEventPolicies,
  },
  {
    name: "update_event_policies",
    description:
      "Partially update an event's built-in policy fields (termsOfService, codeOfConduct, refundPolicy, privacyPolicy, photoPolicy, accessibilityPolicy). " +
      PLAIN_TEXT +
      " A string sets the field, null clears it, a whitespace-only string is stored as null, and an omitted field is left untouched. Unknown parameter names are rejected. dryRun defaults to true; pass dryRun:false to commit. Does not delete policies. Requires Event Administrator and legal:write.",
    inputSchema: {
      type: "object",
      properties: {
        ...EVENT_ID_PROP,
        termsOfService: { type: ["string", "null"], description: "Plain text, null to clear, omit to leave" },
        codeOfConduct: { type: ["string", "null"], description: "Plain text, null to clear, omit to leave" },
        refundPolicy: { type: ["string", "null"], description: "Plain text, null to clear, omit to leave" },
        privacyPolicy: { type: ["string", "null"], description: "Plain text, null to clear, omit to leave" },
        photoPolicy: { type: ["string", "null"], description: "Plain text, null to clear, omit to leave" },
        accessibilityPolicy: { type: ["string", "null"], description: "Plain text, null to clear, omit to leave" },
        ...DRY_RUN_PROP,
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Updates only the built-in columns whose values change. Does not write the other columns. dryRun default true writes nothing and no AuditLog. dryRun:false writes one AuditLog row for the event. " +
      PLAIN_TEXT +
      " Revalidates the organizer settings path only. Public policy routes are force-dynamic; revalidatePath is not evidence the live page changed.",
    tier: "event",
    write: true,
    requiredScopes: WRITE_SCOPES,
    handler: updateEventPolicies,
  },
  {
    name: "upsert_event_custom_policy",
    description:
      "Create or update one custom EventPolicy. " +
      PLAIN_TEXT +
      " Pass id to update that row (it must belong to the authorized event; title may change). Without id, match title case-sensitively and exactly: 0 rows creates (title, body, and boolean isPublished required), 1 row updates, 2 or more refuses with no write. Omitted fields are left untouched on update. isPublished must be a boolean (no string coercion). displayOrder must be an integer. dryRun defaults to true. Does not delete policies. Requires Event Administrator and legal:write.",
    inputSchema: {
      type: "object",
      properties: {
        ...EVENT_ID_PROP,
        id: { type: "string", description: "EventPolicy id. When set, the row must belong to the authorized event." },
        title: { type: "string", description: "Exact case-sensitive title. Required when id is omitted." },
        body: { type: "string", description: "Plain text body. Required on create." },
        isPublished: { type: "boolean", description: "Required on create. Boolean only." },
        displayOrder: { type: "number", description: "Integer sort order. Defaults to 0 on create." },
        ...DRY_RUN_PROP,
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Refuses ambiguous duplicate titles. The write transaction takes a transaction-scoped advisory lock on event id plus title before re-counting, and aborts without inserting if a concurrent duplicate appears. An id update that supplies a title locks that title before the in-transaction reread, including when it matches the pre-transaction row. dryRun default true writes nothing and no AuditLog. A commit writes one AuditLog row in the same transaction as the policy. " +
      PLAIN_TEXT,
    tier: "event",
    write: true,
    requiredScopes: WRITE_SCOPES,
    handler: upsertEventCustomPolicy,
  },
  {
    name: "list_legal_documents",
    description:
      "List site-wide OrganizationLegalDocument rows for every legal doc type, including unpublished drafts. Bodies are markdown. System-wide principals only — an event-scoped key is refused before any legal-document read. eventId is ignored if passed. Requires Event Administrator and legal:write. " +
      TOKEN_LAG +
      " Does not delete documents.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "Ignored. This tool has no event target. Do not rely on it.",
        },
      },
    },
    behaviorSummary:
      "Reuses listLegalDocumentsForAdmin for the singleton organization. Drafts are included. Event-scoped principals are refused by the router before this handler reads legal rows. " +
      TOKEN_LAG,
    tier: "event",
    write: false,
    requiredScopes: WRITE_SCOPES,
    noEventTarget: true,
    handler: listLegalDocuments,
  },
  {
    name: "upsert_legal_document",
    description:
      "Create or update the singleton organization's legal document for one docType. The body is markdown (the only legal tool whose body is markdown). Organization id comes from the singleton Organization row, never from a parameter. System-wide principals only. dryRun defaults to true and does not create an Organization row; a commit may create the singleton if it is missing. Publishing rejects unsubstituted {{TOKEN}} values ({{REFUND_DEADLINE}} is allowed when the featured event supplies a date), bracket placeholders, and an unmodified fallback template — stricter than the organizer form, which is unchanged. Does not delete a document and does not version OrganizationLegalDocument; acceptance snapshots stay in TermsAcceptance. Requires Event Administrator and legal:write. " +
      TOKEN_LAG,
    inputSchema: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "Ignored. This tool has no event target.",
        },
        docType: {
          type: "string",
          description: "LegalDocType: TERMS, PRIVACY, COOKIE, CODE_OF_CONDUCT, ACCESSIBILITY, or REFUNDS",
        },
        title: { type: "string", description: "Document title (trimmed, 200 characters or fewer)" },
        body: { type: "string", description: "Markdown body" },
        effectiveDate: {
          type: ["string", "null"],
          description: "YYYY-MM-DD, or null. Omit for null.",
        },
        isPublished: {
          type: "boolean",
          description: "Boolean only. true runs the publish-time placeholder gate.",
        },
        ...DRY_RUN_PROP,
      },
      required: ["docType", "title", "body", "isPublished"],
    },
    behaviorSummary:
      "Uses validateLegalDocumentInput, isLegalDocType, parseIsoDateOnly, and unpublishedLegalTemplateTokenError, plus findUnresolvedLegalPlaceholders and isUnmodifiedLegalFallbackTemplate when isPublished is true. dryRun default true writes nothing and no AuditLog. dryRun:false writes one AuditLog row. Revalidates LEGAL_DOC_META[docType].path and /organizer/legal. Public legal routes are force-dynamic; revalidatePath is not evidence the live page changed. Does not version OrganizationLegalDocument (TermsAcceptance holds snapshots).",
    tier: "event",
    write: true,
    requiredScopes: WRITE_SCOPES,
    noEventTarget: true,
    handler: upsertLegalDocument,
  },
];
