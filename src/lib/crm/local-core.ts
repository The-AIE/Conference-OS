/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Keep local CRM and contact helpers independent of Prisma so unit tests need no database. */

import { createHash } from "node:crypto";
import { invokePipelineStageTransition } from "@/lib/crm/pipeline-hooks";
import { toPipelineStageKey } from "@/lib/crm/registry";
import type { CrmContactCollision, CrmPipelineStage, Prisma } from "@prisma/client";

export const CRM_SUBJECT_KINDS = [
  "REGISTRATION",
  "SPEAKER",
  "SPONSOR_CONTACT",
  "EVENT_SPONSOR",
  "VENDOR",
  "VOLUNTEER",
  "PARTNER",
] as const;

export type CrmSubjectKindValue = (typeof CRM_SUBJECT_KINDS)[number];

/** List generalized pipeline stages in board-column order. */
export const CRM_PIPELINE_STAGES = [
  "LEAD",
  "PROSPECT",
  "QUALIFIED",
  "PROPOSAL",
  "COMMITTED",
  "PAID",
  "LOST",
] as const;
export type CrmPipelineStageValue = (typeof CRM_PIPELINE_STAGES)[number];

/** Stages that count toward sponsorship pipeline forecast (not LOST or PAID). */
export const CRM_PIPELINE_FORECAST_STAGES: readonly CrmPipelineStageValue[] = [
  "LEAD",
  "PROSPECT",
  "QUALIFIED",
  "PROPOSAL",
  "COMMITTED",
];

/**
 * Treat only forecast stages as open sponsorship deals, excluding paid and lost outcomes. Resolve
 * the effective stage consistently with plan-versus-actual forecasting.
 */
export function isOpenSponsorshipDeal(input: {
  paid: boolean;
  pipelineStage: string | null | undefined;
}): boolean {
  return CRM_PIPELINE_FORECAST_STAGES.includes(resolvePipelineStage(input));
}

export const CRM_PERSON_KINDS = [
  "REGISTRATION",
  "SPEAKER",
  "SPONSOR_CONTACT",
  "VENDOR",
  "VOLUNTEER",
  "PARTNER",
] as const;

export type CrmPersonKind = (typeof CRM_PERSON_KINDS)[number];

export const CRM_ROLE_LABELS: Record<CrmSubjectKindValue, string> = {
  REGISTRATION: "Attendee",
  SPEAKER: "Speaker",
  SPONSOR_CONTACT: "Sponsor contact",
  EVENT_SPONSOR: "Sponsor deal",
  VENDOR: "Vendor",
  VOLUNTEER: "Volunteer",
  PARTNER: "Partner",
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
 * (a tier assignment implies commitment). Early stages (LEAD/PROSPECT/…)
 * are only used when set explicitly.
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
  const effects = invokePipelineStageTransition({
    fromKey: null,
    toKey: toPipelineStageKey(stage as CrmPipelineStage),
  });
  return {
    pipelineStage: stage,
    paid: effects.paid === true,
  };
}

/** Normalize email for CrmContact natural key (lowercase, trim). */
export function normalizeCrmEmail(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const email = raw.trim().toLowerCase();
  if (!email || !email.includes("@")) return null;
  return email.slice(0, 320);
}

/**
 * Flag materially different names sharing an email for manual review rather than automatically
 * merging. Compare trimmed names case-insensitively and flag blank incoming names when the existing
 * contact has a last name.
 */
export function crmNameCollision(
  existing: {
    firstName?: string | null;
    lastName?: string | null;
    companyName?: string | null;
  },
  incoming: {
    firstName?: string | null;
    lastName?: string | null;
    companyName?: string | null;
  },
): boolean {
  const eFirst = (existing.firstName ?? "").trim().toLowerCase();
  const eLast = (existing.lastName ?? "").trim().toLowerCase();
  const iFirst = (incoming.firstName ?? "").trim().toLowerCase();
  const iLast = (incoming.lastName ?? "").trim().toLowerCase();
  if (!iFirst && !iLast) {
    return Boolean(eLast);
  }
  if (eLast && iLast) {
    if (eLast !== iLast) return true;
    if (eFirst && iFirst && eFirst !== iFirst) return true;
  }
  return false;
}

/** Stable CrmContactCollision.upsert key. */
export function crmCollisionSourceFingerprint(input: {
  source: string;
  subjectKind: string;
  subjectId: string;
}): string {
  return `${input.source}:${input.subjectKind}:${input.subjectId}`;
}

/**
 * Ordered contract for listing, fingerprinting, and atomically claiming a reviewed snapshot.
 * The input type and every consumer derive from this tuple. Classify new fields in the typed
 * builder below; unsupported predicates must fail typechecking rather than silently drift.
 * Phone and event scope are included because acceptance uses them after claiming the row.
 */
export const CRM_COLLISION_SNAPSHOT_FIELDS = [
  "incomingEmail",
  "incomingFirstName",
  "incomingLastName",
  "incomingCompanyName",
  "incomingJobTitle",
  "incomingPhone",
  "incomingEventId",
  "incomingTags",
  "incomingRoleHints",
  "existingFirstName",
  "existingLastName",
  "source",
  "sourceLabel",
] as const satisfies readonly (keyof CrmContactCollision)[];

export type CrmCollisionSnapshotFingerprintInput = Pick<
  CrmContactCollision,
  (typeof CRM_COLLISION_SNAPSHOT_FIELDS)[number]
>;

/** Object.fromEntries loses literal keys; the tuple supplies every key exactly once. */
export const CRM_COLLISION_SNAPSHOT_SELECT = Object.fromEntries(
  CRM_COLLISION_SNAPSHOT_FIELDS.map((field) => [field, true]),
) as { [Field in keyof CrmCollisionSnapshotFingerprintInput]: true };

/** Validate every tuple key before serialization or Prisma can turn missing values into wildcards. */
function assertCrmCollisionSnapshot(input: CrmCollisionSnapshotFingerprintInput): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid collision snapshot");
  }
  for (const field of CRM_COLLISION_SNAPSHOT_FIELDS) {
    const value = input[field];
    let valid: boolean;
    switch (field) {
      case "incomingTags":
      case "incomingRoleHints":
        valid = Array.isArray(value) && Array.from(value).every((item) => typeof item === "string");
        break;
      case "incomingEmail":
      case "source":
        valid = typeof value === "string";
        break;
      case "incomingFirstName":
      case "incomingLastName":
      case "incomingCompanyName":
      case "incomingJobTitle":
      case "incomingPhone":
      case "incomingEventId":
      case "existingFirstName":
      case "existingLastName":
      case "sourceLabel":
        valid = value === null || typeof value === "string";
        break;
      default:
        throw new Error(`Unsupported collision snapshot field: ${field satisfies never}`);
    }
    if (!Object.hasOwn(input, field) || !valid) throw new Error("Invalid collision snapshot");
  }
}

/** Select only the validated contract; extra database columns must never reach the client. */
export function projectCrmCollisionSnapshot(input: CrmCollisionSnapshotFingerprintInput) {
  assertCrmCollisionSnapshot(input);
  return Object.fromEntries(
    CRM_COLLISION_SNAPSHOT_FIELDS.map((field) => [field, input[field]]),
  ) as CrmCollisionSnapshotFingerprintInput;
}

/** Exact storage predicates for the atomic claim, derived from the same projection as the token. */
export function buildCrmCollisionSnapshot(input: CrmCollisionSnapshotFingerprintInput) {
  const fields = projectCrmCollisionSnapshot(input);
  const where: Prisma.CrmContactCollisionWhereInput = {
    ...fields,
    incomingTags: { equals: fields.incomingTags },
    incomingRoleHints: { equals: fields.incomingRoleHints },
  };
  return { where };
}

/** Opaque, versioned freshness token. Never emit or log the canonical snapshot material. */
export function crmCollisionSnapshotFingerprint(input: CrmCollisionSnapshotFingerprintInput): string {
  const fields = projectCrmCollisionSnapshot(input);
  const values = CRM_COLLISION_SNAPSHOT_FIELDS.map((field) => {
    const value = fields[field];
    return Array.isArray(value) ? [...new Set(value)].sort() : value;
  });
  return `sha256:${createHash("sha256").update(JSON.stringify(values)).digest("hex")}`;
}

/**
 * PARTNER self-link identity. Encodes eventId so the same prospect can
 * exist on two events without collapsing under
 * @@unique([contactId, subjectKind, subjectId]).
 */
export function partnerSelfLinkSubjectId(
  contactId: string,
  eventId: string,
): string {
  return `${contactId}:${eventId}`;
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
  const out = Object.fromEntries(
    CRM_PIPELINE_STAGES.map((s) => [s, [] as T[]]),
  ) as Record<CrmPipelineStageValue, T[]>;
  for (const deal of deals) {
    out[deal.stage].push(deal);
  }
  return out;
}

/**
 * Sum pipeline amounts for forecast stages. Used to feed sponsorship plan
 * vs RevenueTarget when organizers set deal amounts.
 */
export function sumPipelineForecastCents(
  deals: Array<{
    stage: CrmPipelineStageValue;
    amountCents: number | null | undefined;
  }>,
): number {
  let sum = 0;
  for (const d of deals) {
    if (!CRM_PIPELINE_FORECAST_STAGES.includes(d.stage)) continue;
    if (d.amountCents != null && d.amountCents > 0) sum += d.amountCents;
  }
  return sum;
}

/** Pagination clamp for contact-first people lists. */
export function clampCrmPeoplePageSize(limit?: number | null): number {
  const n = limit == null ? 50 : Math.floor(Number(limit));
  if (!Number.isFinite(n) || n < 1) return 50;
  return Math.min(n, 200);
}
