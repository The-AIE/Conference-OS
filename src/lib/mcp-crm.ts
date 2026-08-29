/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * MCP CRM tool handlers (#880). Thin wrappers over focused CRM services — no
 * parallel query logic. ACL (role tier + event scope) is enforced by
 * handleMcpRequest before these run.
 *
 * Write tools default to dryRun=true (F-25). Pass dryRun=false (or confirm=true)
 * to apply.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { getCrmContactRoleHistory } from "./crm/contact-history";
import { addCrmNote, addCrmTask, assignCrmTag } from "./crm/subject-commands";
import { listCrmPeople } from "./crm/people-read";
import { listUnrenewedSponsors } from "./crm/renewal-read";
import { listSupportCases } from "./crm/support-case-read";
import type { McpAuthContext } from "./mcp-acl";
import { mcpAuditActor } from "./mcp-acl";
import { CRM_SUBJECT_KINDS } from "./crm/local-core";
import { setCrmPipelineStage } from "./crm/pipeline-command";
import { listCrmPipelineDeals } from "./crm/pipeline-read";
import { getCrmSubjectBundle } from "./crm/subject-bundle";

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) => Promise<unknown>;

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function reqStr(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== "string" || !v) {
    throw new Error(`Missing required parameter: ${key}`);
  }
  return v;
}

function optBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return undefined;
}

function optNum(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/**
 * Immutable authorized event scope from the MCP router.
 * Never fall back to client-supplied params.eventId (cross-event leak).
 */
function requireAuthorizedEventId(eventId: string | null): string {
  if (!eventId || typeof eventId !== "string" || !eventId.trim()) {
    throw new Error(
      "eventId is required — use an event-scoped key or pass eventId (system-wide keys only)",
    );
  }
  return eventId.trim();
}

/**
 * F-25 dry-run gate: default dry-run ON.
 * Apply only when dryRun=false or confirm=true.
 */
export function crmWriteIsDryRun(params: Record<string, unknown>): boolean {
  if (optBool(params.confirm) === true) return false;
  if (optBool(params.dryRun) === false) return false;
  return true;
}

async function resolveEventSlug(eventId: string): Promise<string> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });
  if (!event) throw new Error("Event not found");
  return event.slug;
}

function actorClerkId(ctx: McpAuthContext): string | null {
  if ((ctx.principalType ?? "API_KEY") === "CLERK") {
    return ctx.clerkUserId || ctx.keyId;
  }
  return null;
}

async function auditCrmWrite(
  ctx: McpAuthContext,
  action: string,
  entityType: string,
  entityId: string,
  diff: Record<string, unknown>,
) {
  const actor = mcpAuditActor(ctx);
  await prisma.auditLog.create({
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

// ─── Read handlers ───────────────────────────────────────────────────────

/**
 * Search/list CRM contacts for an event (contact spine + role kinds).
 * Delegates to listCrmPeople — no parallel query language.
 */
async function crmSearchContacts(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const eid = requireAuthorizedEventId(eventId);
  const slug = await resolveEventSlug(eid);
  const isEventScoped = ctx.eventId != null;
  const result = await listCrmPeople(eid, slug, {
    q: str(params.q) ?? str(params.query),
    kind: str(params.kind) ?? null,
    cursor: str(params.cursor) ?? null,
    limit: optNum(params.limit) ?? null,
    includeOrganizationProspects: !isEventScoped,
  });

  const includeHistory = optBool(params.includeHistory) === true;
  let people = result.people;
  if (includeHistory) {
    people = await Promise.all(
      result.people.map(async (p) => {
        if (!p.contactId) return { ...p, roleHistory: null };
        if (isEventScoped) {
          await requireContactEventLink(p.contactId, eid);
        }
        const hist = await getCrmContactRoleHistory(p.contactId);
        return {
          ...p,
          roleHistory: hist.available ? hist.roles : null,
        };
      }),
    );
  }

  return {
    eventId: eid,
    people,
    nextCursor: result.nextCursor,
    pageSize: result.pageSize,
    legacyFallbackSources: result.legacyFallbackSources,
  };
}

async function requireContactEventLink(
  contactId: string,
  eventId: string,
): Promise<void> {
  const link = await prisma.crmContactLink.findFirst({
    where: { contactId, eventId },
    select: { id: true },
  });
  if (!link) {
    throw new Error("Contact is not associated with this event");
  }
}

/**
 * Contact-spine role history.
 * Event-scoped keys may only read history when the contact appears on that event.
 * System-wide keys (null authorized eventId + null key scope) may read cross-event.
 */
async function crmGetContactHistory(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const contactId = reqStr(params, "contactId");
  // Event-scoped keys must prove the contact is linked to their event.
  if (ctx.eventId) {
    const eid = requireAuthorizedEventId(eventId ?? ctx.eventId);
    await requireContactEventLink(contactId, eid);
  }
  return getCrmContactRoleHistory(contactId);
}

/**
 * Pipeline deals (stage + amount) for an event. Delegates to listCrmPipelineDeals.
 */
async function crmListPipeline(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null,
) {
  const eid = requireAuthorizedEventId(eventId);
  const slug = await resolveEventSlug(eid);
  const pipeline = await listCrmPipelineDeals(eid, slug);
  return { eventId: eid, ...pipeline };
}

/**
 * Notes, tasks, tags, activities, and merged timeline for a CRM subject.
 */
async function crmGetSubject(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null,
) {
  const eid = requireAuthorizedEventId(eventId);
  const kind = reqStr(params, "subjectKind");
  const subjectId = reqStr(params, "subjectId");
  const bundle = await getCrmSubjectBundle(eid, kind, subjectId);
  if (!bundle) throw new Error("Subject not found for this event");
  return { eventId: eid, ...bundle };
}

/**
 * Support cases by queue/status. Always event-scoped via authorized eventId.
 * Degrades when SupportCase models are absent.
 */
async function crmListSupportCases(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null,
) {
  const eid = requireAuthorizedEventId(eventId);
  return listSupportCases({
    eventId: eid,
    queue: str(params.queue) ?? null,
    status: str(params.status) ?? null,
    limit: optNum(params.limit) ?? null,
  });
}

/**
 * Answer "which 2025 sponsors haven't renewed for 2026" (or any year pair /
 * event pair) via contact spine when available.
 *
 * Event-scoped keys: targetEventId is forced to the authorized event.
 * System-wide keys may pass targetEventId explicitly.
 */
export async function crmUnrenewedSponsors(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const priorYear = optNum(params.priorYear);
  const targetYear = optNum(params.targetYear);
  // Event-scoped keys cannot probe other events via priorEventId/targetEventId.
  const isEventScoped = Boolean(ctx.eventId);
  const priorEventId = isEventScoped ? undefined : str(params.priorEventId);
  const targetEventId = isEventScoped
    ? requireAuthorizedEventId(eventId ?? ctx.eventId)
    : (str(params.targetEventId) ?? eventId ?? undefined);

  if (priorYear == null && !priorEventId) {
    throw new Error(
      "Provide priorYear (e.g. 2025) or priorEventId so we know which sponsors to compare",
    );
  }
  if (targetYear == null && !targetEventId) {
    throw new Error(
      "Provide targetYear (e.g. 2026), targetEventId, or use an event-scoped key",
    );
  }

  return listUnrenewedSponsors({
    priorYear: priorYear ?? undefined,
    targetYear: targetYear ?? undefined,
    priorEventId: priorEventId ?? undefined,
    targetEventId: targetEventId ?? undefined,
  });
}

// ─── Write handlers (dry-run default) ────────────────────────────────────

export async function crmAddNote(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const eid = requireAuthorizedEventId(eventId);
  const dryRun = crmWriteIsDryRun(params);
  const result = await addCrmNote({
    eventId: eid,
    subjectKind: reqStr(params, "subjectKind"),
    subjectId: reqStr(params, "subjectId"),
    body: reqStr(params, "body"),
    actorClerkId: actorClerkId(ctx),
    dryRun,
  });
  if (!result.ok) throw new Error(result.error);
  if (!result.dryRun) {
    await auditCrmWrite(
      ctx,
      "CRM_NOTE_ADDED",
      "crm_note",
      result.applied.noteId ?? "unknown",
      {
        eventId: eid,
        ...result.applied,
      },
    );
  }
  return result;
}

async function crmCreateTask(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const eid = requireAuthorizedEventId(eventId);
  const dryRun = crmWriteIsDryRun(params);
  const result = await addCrmTask({
    eventId: eid,
    subjectKind: reqStr(params, "subjectKind"),
    subjectId: reqStr(params, "subjectId"),
    title: reqStr(params, "title"),
    dueAtIso: str(params.dueAt) ?? null,
    actorClerkId: actorClerkId(ctx),
    dryRun,
  });
  if (!result.ok) throw new Error(result.error);
  if (!result.dryRun) {
    await auditCrmWrite(
      ctx,
      "CRM_TASK_CREATED",
      "crm_task",
      result.applied.taskId ?? "unknown",
      {
        eventId: eid,
        ...result.applied,
      },
    );
  }
  return result;
}

async function crmSetPipelineStage(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const eid = requireAuthorizedEventId(eventId);
  const dryRun = crmWriteIsDryRun(params);
  const amount = optNum(params.amountCents);
  const result = await setCrmPipelineStage({
    eventId: eid,
    eventSponsorId: reqStr(params, "eventSponsorId"),
    stage: reqStr(params, "stage"),
    amountCents: amount !== undefined ? amount : undefined,
    expectedCloseAtIso: str(params.expectedCloseAt),
    actorClerkId: actorClerkId(ctx),
    dryRun,
  });
  if (!result.ok) throw new Error(result.error);
  if (!result.dryRun) {
    await auditCrmWrite(
      ctx,
      "CRM_PIPELINE_STAGE",
      "event_sponsor",
      result.applied.eventSponsorId,
      { eventId: eid, ...result.applied },
    );
  }
  return result;
}

async function crmAddTag(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const eid = requireAuthorizedEventId(eventId);
  const dryRun = crmWriteIsDryRun(params);
  const result = await assignCrmTag({
    eventId: eid,
    subjectKind: reqStr(params, "subjectKind"),
    subjectId: reqStr(params, "subjectId"),
    tagName: reqStr(params, "tagName"),
    actorClerkId: actorClerkId(ctx),
    dryRun,
  });
  if (!result.ok) throw new Error(result.error);
  if (!result.dryRun) {
    await auditCrmWrite(
      ctx,
      "CRM_TAG_ADDED",
      "crm_tag",
      result.applied.tagId ?? "unknown",
      {
        eventId: eid,
        ...result.applied,
      },
    );
  }
  return result;
}

// ─── Registry fragments (merged into MCP_TOOLS) ──────────────────────────

export interface McpCrmToolFragment {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<
      string,
      { type: string; description?: string; items?: { type: string } }
    >;
    required?: string[];
  };
  behaviorSummary: string;
  tier: "read" | "speaker" | "event" | "system";
  write: boolean;
  handler: ToolHandler;
}

const SUBJECT_KIND_HELP = CRM_SUBJECT_KINDS.join(", ");
const STAGE_HELP =
  "Lowercase stage key returned by crm_list_pipeline.stages (seeded uppercase enum aliases remain accepted)";

const DRY_RUN_PROPS = {
  dryRun: {
    type: "boolean",
    description:
      "Default true (F-25). Preview only — no write. Set false to apply (or pass confirm=true).",
  },
  confirm: {
    type: "boolean",
    description: "When true, applies the write (same as dryRun=false).",
  },
} as const;

/**
 * CRM MCP tools. All event-tier: event_admin / cos_admin / Clerk mcpAdmin.
 * Reads are not on bare read-only keys (CRM contains PII).
 */
export const MCP_CRM_TOOLS: readonly McpCrmToolFragment[] = [
  {
    name: "crm_search_contacts",
    description:
      "Search/list CRM contacts for an event (roles, tags, contact spine id). Optional includeHistory adds cross-event role history per contact. Requires Event Administrator.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "Event ID (inherited from event-scoped keys)",
        },
        q: {
          type: "string",
          description: "Search query (name, email, org, tags)",
        },
        kind: {
          type: "string",
          description: `Optional person kind filter: ${SUBJECT_KIND_HELP}`,
        },
        cursor: {
          type: "string",
          description: "Pagination cursor from previous page",
        },
        limit: {
          type: "number",
          description: "Page size (clamped by CRM defaults)",
        },
        includeHistory: {
          type: "boolean",
          description:
            "When true, attach cross-event roleHistory via contact spine",
        },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Delegates to listCrmPeople (+ optional getCrmContactRoleHistory). Returns people rows with kinds/roles/tags/contactId, nextCursor, and page-local legacyFallbackSources. Event-scoped.",
    tier: "event",
    write: false,
    handler: crmSearchContacts,
  },
  {
    name: "crm_get_contact_history",
    description:
      "Cross-event role history for a CrmContact id (events + subject kinds across years). Answers multi-year sponsor/speaker questions via the contact spine. Requires Event Administrator.",
    inputSchema: {
      type: "object",
      properties: {
        contactId: {
          type: "string",
          description: "CrmContact id from crm_search_contacts",
        },
        eventId: {
          type: "string",
          description:
            "Optional; used only for event-scope authorization of the calling key",
        },
      },
      required: ["contactId"],
    },
    behaviorSummary:
      "Delegates to getCrmContactRoleHistory. Returns contact profile + links (event name/slug/dates, subjectKind). Degrades when org spine is missing.",
    tier: "event",
    write: false,
    handler: crmGetContactHistory,
  },
  {
    name: "crm_list_pipeline",
    description:
      "List sponsorship pipeline deals for an event (stage, amountCents, paid, tier, tags). Requires Event Administrator.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string", description: "Event ID" },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Delegates to listCrmPipelineDeals. Returns ordered sponsor_deal stage definitions plus a flat deals array; each deal carries its stage key and whether that key is configured.",
    tier: "event",
    write: false,
    handler: crmListPipeline,
  },
  {
    name: "crm_get_subject",
    description:
      "Get CRM subject detail plus notes, tasks, tags, activities, and merged timeline. Requires Event Administrator.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string", description: "Event ID" },
        subjectKind: {
          type: "string",
          description: SUBJECT_KIND_HELP,
        },
        subjectId: {
          type: "string",
          description: "Subject row id for that kind",
        },
      },
      required: ["eventId", "subjectKind", "subjectId"],
    },
    behaviorSummary:
      "Delegates to getCrmSubjectBundle (resolveCrmSubject + loadCrmSubjectEnrichment + buildSubjectTimeline).",
    tier: "event",
    write: false,
    handler: crmGetSubject,
  },
  {
    name: "crm_list_support_cases",
    description:
      "List support desk cases by queue/status when SupportCase models exist; otherwise returns available=false (graceful degrade for pre-#877 deployments). Requires Event Administrator.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "Optional event scope for authorization",
        },
        queue: { type: "string", description: "Optional queue filter" },
        status: { type: "string", description: "Optional status filter" },
        limit: { type: "number", description: "Max rows (1–100, default 50)" },
      },
    },
    behaviorSummary:
      "Delegates to listSupportCases. No hard failure when models absent — returns available=false + reason.",
    tier: "event",
    write: false,
    handler: crmListSupportCases,
  },
  {
    name: "crm_unrenewed_sponsors",
    description:
      "Which prior-year sponsors have not renewed for a target year/event. Example: priorYear=2025, targetYear=2026. Uses contact spine when available. Requires Event Administrator.",
    inputSchema: {
      type: "object",
      properties: {
        priorYear: {
          type: "number",
          description: "Prior sponsorship year (e.g. 2025)",
        },
        targetYear: {
          type: "number",
          description:
            "Renewal year (e.g. 2026). Defaults to priorYear+1 when omitted.",
        },
        priorEventId: {
          type: "string",
          description:
            "Optional explicit prior event id (overrides year match)",
        },
        targetEventId: {
          type: "string",
          description:
            "Optional target event id; event-scoped keys inherit their event as target when omitted",
        },
        eventId: {
          type: "string",
          description:
            "Alias for targetEventId for ACL inheritance on scoped keys",
        },
      },
    },
    behaviorSummary:
      "Delegates to listUnrenewedSponsors. Match mode contact_spine or company_or_email. Returns unrenewed companies with prior deal details.",
    tier: "event",
    write: false,
    handler: crmUnrenewedSponsors,
  },
  {
    name: "crm_add_note",
    description:
      "Add a CRM note on a subject. Default dryRun=true (preview only). Set dryRun=false or confirm=true to apply. Requires Event Administrator.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string" },
        subjectKind: { type: "string", description: SUBJECT_KIND_HELP },
        subjectId: { type: "string" },
        body: { type: "string", description: "Note body (1–8000 chars)" },
        ...DRY_RUN_PROPS,
      },
      required: ["eventId", "subjectKind", "subjectId", "body"],
    },
    behaviorSummary:
      "Delegates to addCrmNote. dryRun default true. Writes audit CRM_NOTE_ADDED on apply.",
    tier: "event",
    write: true,
    handler: crmAddNote,
  },
  {
    name: "crm_create_task",
    description:
      "Create a CRM task on a subject. Default dryRun=true. Set dryRun=false or confirm=true to apply. Requires Event Administrator.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string" },
        subjectKind: { type: "string", description: SUBJECT_KIND_HELP },
        subjectId: { type: "string" },
        title: { type: "string", description: "Task title (1–240 chars)" },
        dueAt: { type: "string", description: "Optional ISO due datetime" },
        ...DRY_RUN_PROPS,
      },
      required: ["eventId", "subjectKind", "subjectId", "title"],
    },
    behaviorSummary:
      "Delegates to addCrmTask. dryRun default true. Audits CRM_TASK_CREATED on apply.",
    tier: "event",
    write: true,
    handler: crmCreateTask,
  },
  {
    name: "crm_set_pipeline_stage",
    description: `Set sponsorship pipeline stage on an EVENT_SPONSOR deal (${STAGE_HELP}). PAID sets paid=true. Default dryRun=true. Requires Event Administrator.`,
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string" },
        eventSponsorId: {
          type: "string",
          description: "EventSponsor deal id (from crm_list_pipeline)",
        },
        stage: { type: "string", description: STAGE_HELP },
        amountCents: {
          type: "number",
          description: "Optional pipeline amount in cents",
        },
        expectedCloseAt: {
          type: "string",
          description: "Optional ISO expected close date",
        },
        ...DRY_RUN_PROPS,
      },
      required: ["eventId", "eventSponsorId", "stage"],
    },
    behaviorSummary:
      "Delegates to the shared dynamic sponsor-pipeline stage service. dryRun default true. Audits CRM_PIPELINE_STAGE on apply.",
    tier: "event",
    write: true,
    handler: crmSetPipelineStage,
  },
  {
    name: "crm_add_tag",
    description:
      "Assign a CRM tag to a subject (creates tag if needed). Default dryRun=true. Set dryRun=false or confirm=true to apply. Requires Event Administrator.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string" },
        subjectKind: { type: "string", description: SUBJECT_KIND_HELP },
        subjectId: { type: "string" },
        tagName: { type: "string", description: "Tag name (1–64 chars)" },
        ...DRY_RUN_PROPS,
      },
      required: ["eventId", "subjectKind", "subjectId", "tagName"],
    },
    behaviorSummary:
      "Delegates to assignCrmTag. dryRun default true. Audits CRM_TAG_ADDED on apply.",
    tier: "event",
    write: true,
    handler: crmAddTag,
  },
];
