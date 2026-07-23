/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for #83 B42 local CRM. Free of Prisma so unit tests need no DB.
 * People/orgs are views over existing ConferenceOS rows; this module only
 * normalizes kinds, pipeline stages, tags, and timeline merge logic.
 */

export const CRM_SUBJECT_KINDS = [
  "REGISTRATION",
  "SPEAKER",
  "SPONSOR_CONTACT",
  "EVENT_SPONSOR",
  "VENDOR",
  "VOLUNTEER",
] as const;

export type CrmSubjectKindValue = (typeof CRM_SUBJECT_KINDS)[number];

export const CRM_PIPELINE_STAGES = ["PROSPECT", "COMMITTED", "PAID"] as const;
export type CrmPipelineStageValue = (typeof CRM_PIPELINE_STAGES)[number];

export const CRM_PERSON_KINDS = [
  "REGISTRATION",
  "SPEAKER",
  "SPONSOR_CONTACT",
  "VENDOR",
  "VOLUNTEER",
] as const;

export type CrmPersonKind = (typeof CRM_PERSON_KINDS)[number];

export const CRM_ROLE_LABELS: Record<CrmSubjectKindValue, string> = {
  REGISTRATION: "Attendee",
  SPEAKER: "Speaker",
  SPONSOR_CONTACT: "Sponsor contact",
  EVENT_SPONSOR: "Sponsor deal",
  VENDOR: "Vendor",
  VOLUNTEER: "Volunteer",
};

export function isCrmSubjectKind(value: string): value is CrmSubjectKindValue {
  return (CRM_SUBJECT_KINDS as readonly string[]).includes(value);
}

export function isCrmPersonKind(value: string): value is CrmPersonKind {
  return (CRM_PERSON_KINDS as readonly string[]).includes(value);
}

export function isCrmPipelineStage(
  value: string,
): value is CrmPipelineStageValue {
  return (CRM_PIPELINE_STAGES as readonly string[]).includes(value);
}

/**
 * Resolve effective pipeline stage for an EventSponsor deal.
 * Explicit `pipelineStage` wins; otherwise paid → PAID, else COMMITTED
 * (a tier assignment implies commitment). PROSPECT is only when set explicitly.
 */
export function resolvePipelineStage(input: {
  paid: boolean;
  pipelineStage: string | null | undefined;
}): CrmPipelineStageValue {
  if (input.paid) return "PAID";
  if (
    input.pipelineStage &&
    isCrmPipelineStage(input.pipelineStage) &&
    input.pipelineStage !== "PAID"
  ) {
    return input.pipelineStage;
  }
  return "COMMITTED";
}

/** When moving a deal to PAID, also set paid=true. Leaving PAID clears paid. */
export function pipelineStageWriteSideEffects(
  stage: CrmPipelineStageValue,
): { pipelineStage: CrmPipelineStageValue; paid: boolean } {
  return {
    pipelineStage: stage,
    paid: stage === "PAID",
  };
}

export function normalizeCrmTagName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").slice(0, 64);
}

export function isValidCrmTagName(name: string): boolean {
  const n = normalizeCrmTagName(name);
  return n.length >= 1 && n.length <= 64;
}

export function normalizeCrmNoteBody(raw: string): string {
  return raw.trim().slice(0, 8000);
}

export function isValidCrmNoteBody(body: string): boolean {
  const n = normalizeCrmNoteBody(body);
  return n.length >= 1 && n.length <= 8000;
}

export function normalizeCrmTaskTitle(raw: string): string {
  return raw.trim().slice(0, 240);
}

export function isValidCrmTaskTitle(title: string): boolean {
  const n = normalizeCrmTaskTitle(title);
  return n.length >= 1 && n.length <= 240;
}

export interface CrmTimelineItem {
  id: string;
  kind: string;
  summary: string;
  at: Date;
  source: "system" | "crm";
}

/**
 * Merge derived system events with explicit CrmActivity rows, newest first.
 * Dedupes by id when both sides share an id (CRM rows win).
 */
export function mergeCrmTimeline(
  systemItems: CrmTimelineItem[],
  crmItems: CrmTimelineItem[],
): CrmTimelineItem[] {
  const byId = new Map<string, CrmTimelineItem>();
  for (const item of systemItems) {
    byId.set(item.id, item);
  }
  for (const item of crmItems) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort(
    (a, b) => b.at.getTime() - a.at.getTime(),
  );
}

export function buildRegistrationSystemTimeline(input: {
  registrationId: string;
  createdAt: Date;
  checkInAt: Date | null;
  status: string;
  broadcastHits?: Array<{ id: string; sentAt: Date; subject: string | null }>;
}): CrmTimelineItem[] {
  const items: CrmTimelineItem[] = [
    {
      id: `reg-created-${input.registrationId}`,
      kind: "registered",
      summary: `Registered (${input.status})`,
      at: input.createdAt,
      source: "system",
    },
  ];
  if (input.checkInAt) {
    items.push({
      id: `reg-checkin-${input.registrationId}`,
      kind: "checked_in",
      summary: "Checked in",
      at: input.checkInAt,
      source: "system",
    });
  }
  for (const hit of input.broadcastHits ?? []) {
    items.push({
      id: `broadcast-${hit.id}`,
      kind: "broadcast",
      summary: hit.subject
        ? `Received broadcast: ${hit.subject}`
        : "Received broadcast",
      at: hit.sentAt,
      source: "system",
    });
  }
  return items;
}

export function personDisplayName(parts: {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  companyName?: string | null;
  email?: string | null;
}): string {
  const full = [parts.firstName, parts.lastName]
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(" ");
  if (full) return full;
  if (parts.name?.trim()) return parts.name.trim();
  if (parts.companyName?.trim()) return parts.companyName.trim();
  if (parts.email?.trim()) return parts.email.trim();
  return "Unknown";
}

export function matchPeopleQuery(
  row: {
    name: string;
    email: string | null;
    organization: string | null;
    roles: string[];
    tags: string[];
  },
  q: string,
): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const hay = [
    row.name,
    row.email ?? "",
    row.organization ?? "",
    ...row.roles,
    ...row.tags,
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(needle);
}

export function filterPeopleByKind(
  kindFilter: string | null | undefined,
  roles: string[],
): boolean {
  if (!kindFilter || kindFilter === "all") return true;
  return roles.includes(kindFilter);
}

/** Group pipeline deals into board columns in stage order. */
export function groupDealsByStage<T extends { stage: CrmPipelineStageValue }>(
  deals: T[],
): Record<CrmPipelineStageValue, T[]> {
  const out: Record<CrmPipelineStageValue, T[]> = {
    PROSPECT: [],
    COMMITTED: [],
    PAID: [],
  };
  for (const deal of deals) {
    out[deal.stage].push(deal);
  }
  return out;
}
