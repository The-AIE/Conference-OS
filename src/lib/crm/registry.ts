/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * CRM kernel P1 — host-declared subject registry.
 *
 * The kernel does not know what a "sponsor" is. ConferenceOS supplies this
 * table at the host boundary. A future host registers its own kinds by
 * supplying an equivalent table. Prisma enums stay frozen; new reads prefer
 * the string key and fall back to the enum.
 */

import type { CrmPipelineStage, CrmSubjectKind } from "@prisma/client";

export const CRM_SUBJECT_KIND_KEYS = [
  "registration",
  "speaker",
  "sponsor_contact",
  "event_sponsor",
  "vendor",
  "volunteer",
  "partner",
] as const;

export type CrmSubjectKindKey = (typeof CRM_SUBJECT_KIND_KEYS)[number];

export type SubjectKindRegistryEntry = {
  enumValue: CrmSubjectKind;
  label: string;
};

/**
 * Host-declared subject kinds. Keys are the stable string identifiers the
 * kernel stores; `enumValue` is the frozen Prisma counterpart for the
 * transition. Labels are display-only and belong to the host.
 */
export const SUBJECT_KIND_REGISTRY = {
  registration: { enumValue: "REGISTRATION", label: "Attendee" },
  speaker: { enumValue: "SPEAKER", label: "Speaker" },
  sponsor_contact: { enumValue: "SPONSOR_CONTACT", label: "Sponsor contact" },
  event_sponsor: { enumValue: "EVENT_SPONSOR", label: "Sponsor deal" },
  vendor: { enumValue: "VENDOR", label: "Vendor" },
  volunteer: { enumValue: "VOLUNTEER", label: "Volunteer" },
  partner: { enumValue: "PARTNER", label: "Partner" },
} as const satisfies Record<CrmSubjectKindKey, SubjectKindRegistryEntry>;

/**
 * Exhaustiveness: adding a Prisma enum variant without a registry entry
 * fails to typecheck. Deleting a mapping here also fails typecheck.
 */
export const SUBJECT_KIND_ENUM_TO_KEY = {
  REGISTRATION: "registration",
  SPEAKER: "speaker",
  SPONSOR_CONTACT: "sponsor_contact",
  EVENT_SPONSOR: "event_sponsor",
  VENDOR: "vendor",
  VOLUNTEER: "volunteer",
  PARTNER: "partner",
} as const satisfies Record<CrmSubjectKind, CrmSubjectKindKey>;

export const CRM_PIPELINE_STAGE_KEYS = [
  "lead",
  "prospect",
  "qualified",
  "proposal",
  "committed",
  "paid",
  "lost",
] as const;

export type CrmPipelineStageKey = (typeof CRM_PIPELINE_STAGE_KEYS)[number];

export type PipelineStageRegistryEntry = {
  enumValue: CrmPipelineStage;
  name: string;
  position: number;
};

export const PIPELINE_STAGE_REGISTRY = {
  lead: { enumValue: "LEAD", name: "Lead", position: 0 },
  prospect: { enumValue: "PROSPECT", name: "Prospect", position: 1 },
  qualified: { enumValue: "QUALIFIED", name: "Qualified", position: 2 },
  proposal: { enumValue: "PROPOSAL", name: "Proposal", position: 3 },
  committed: { enumValue: "COMMITTED", name: "Committed", position: 4 },
  paid: { enumValue: "PAID", name: "Paid", position: 5 },
  lost: { enumValue: "LOST", name: "Lost", position: 6 },
} as const satisfies Record<CrmPipelineStageKey, PipelineStageRegistryEntry>;

export const PIPELINE_STAGE_ENUM_TO_KEY = {
  LEAD: "lead",
  PROSPECT: "prospect",
  QUALIFIED: "qualified",
  PROPOSAL: "proposal",
  COMMITTED: "committed",
  PAID: "paid",
  LOST: "lost",
} as const satisfies Record<CrmPipelineStage, CrmPipelineStageKey>;

export const DEFAULT_SPONSOR_PIPELINE_KEY = "sponsor_deal";
export const DEFAULT_SPONSOR_PIPELINE_NAME = "Sponsor deal";
export const DEFAULT_SPONSOR_PIPELINE_SUBJECT_KEY =
  "event_sponsor" satisfies CrmSubjectKindKey;

export function isCrmSubjectKindKey(
  value: string,
): value is CrmSubjectKindKey {
  return (CRM_SUBJECT_KIND_KEYS as readonly string[]).includes(value);
}

export function isLegacySubjectKind(value: string): value is CrmSubjectKind {
  return Object.hasOwn(SUBJECT_KIND_ENUM_TO_KEY, value);
}

export function toSubjectKindKey(enumValue: CrmSubjectKind): CrmSubjectKindKey {
  return SUBJECT_KIND_ENUM_TO_KEY[enumValue];
}

export function toLegacySubjectKind(key: CrmSubjectKindKey): CrmSubjectKind {
  return SUBJECT_KIND_REGISTRY[key].enumValue;
}

/**
 * New read path. Prefers the string companion; falls back to converting
 * the frozen enum when the companion is still null.
 */
export function resolveSubjectKindKey(input: {
  subjectKindKey?: string | null;
  subjectKind?: CrmSubjectKind | string | null;
}): CrmSubjectKindKey | null {
  if (input.subjectKindKey && isCrmSubjectKindKey(input.subjectKindKey)) {
    return input.subjectKindKey;
  }
  if (input.subjectKind && isLegacySubjectKind(input.subjectKind)) {
    return toSubjectKindKey(input.subjectKind);
  }
  return null;
}

/** Dual-write payload for required subjectKind columns. */
export function subjectKindWriteFields(kind: CrmSubjectKind): {
  subjectKind: CrmSubjectKind;
  subjectKindKey: CrmSubjectKindKey;
} {
  return {
    subjectKind: kind,
    subjectKindKey: toSubjectKindKey(kind),
  };
}

/** Dual-write payload for nullable subjectKind columns (SupportCase). */
export function optionalSubjectKindWriteFields(
  kind: CrmSubjectKind | null | undefined,
): {
  subjectKind: CrmSubjectKind | null;
  subjectKindKey: CrmSubjectKindKey | null;
} {
  if (kind == null) {
    return { subjectKind: null, subjectKindKey: null };
  }
  return {
    subjectKind: kind,
    subjectKindKey: toSubjectKindKey(kind),
  };
}

/** Dual-write payload for CrmDeliverableTemplate.appliesToRole. */
export function appliesToRoleWriteFields(
  kind: CrmSubjectKind | null | undefined,
): {
  appliesToRole: CrmSubjectKind | null;
  appliesToRoleKey: CrmSubjectKindKey | null;
} {
  if (kind == null) {
    return { appliesToRole: null, appliesToRoleKey: null };
  }
  return {
    appliesToRole: kind,
    appliesToRoleKey: toSubjectKindKey(kind),
  };
}

/** Dual-write payload for CrmContactCollision.incomingSubjectKind. */
export function incomingSubjectKindWriteFields(kind: CrmSubjectKind): {
  incomingSubjectKind: CrmSubjectKind;
  incomingSubjectKindKey: CrmSubjectKindKey;
} {
  return {
    incomingSubjectKind: kind,
    incomingSubjectKindKey: toSubjectKindKey(kind),
  };
}

export function isCrmPipelineStageKey(
  value: string,
): value is CrmPipelineStageKey {
  return (CRM_PIPELINE_STAGE_KEYS as readonly string[]).includes(value);
}

export function toPipelineStageKey(
  enumValue: CrmPipelineStage,
): CrmPipelineStageKey {
  return PIPELINE_STAGE_ENUM_TO_KEY[enumValue];
}

export function toLegacyPipelineStage(
  key: CrmPipelineStageKey,
): CrmPipelineStage {
  return PIPELINE_STAGE_REGISTRY[key].enumValue;
}

/** Deterministic seed id for an org's default sponsor_deal pipeline. */
export function defaultSponsorPipelineId(organizationId: string): string {
  return `crmpl_${organizationId}`;
}

/** Deterministic seed id for one stage of the default sponsor_deal pipeline. */
export function defaultSponsorStageDefId(
  organizationId: string,
  stageKey: CrmPipelineStageKey,
): string {
  return `crmps_${organizationId}_${stageKey}`;
}
