/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Role-based success checklists (#73 / B32).
 *
 * Pure, derived items only — every `done` flag comes from existing app state.
 * Items that cannot be evaluated reliably are omitted (not faked as always-false).
 *
 * Omitted by design (no reliable first-party signal without schema work):
 * - PWA install, travel logistics, session-level feedback
 * - Speaker AFTER manual follow-ups without persistence
 * - Sponsor AFTER ROI without a model
 * - Organizer "check-in staffed" via EventMember (roles are OWNER/ADMIN/REVIEWER only)
 */

export type SuccessChecklistRole =
  | 'attendee'
  | 'speaker'
  | 'sponsor'
  | 'organizer';

export type ChecklistPhase = 'before' | 'during' | 'after';

export type SuccessChecklistItem = {
  id: string;
  title: string;
  description: string;
  href: string;
  phase: ChecklistPhase;
  done: boolean;
  /** Required items count toward progress; optional discovery tips do not. */
  optional: boolean;
};

export type SuccessChecklist = {
  role: SuccessChecklistRole;
  items: SuccessChecklistItem[];
  requiredTotal: number;
  requiredDone: number;
  /** 0–100 integer over required items; 100 when none are required. */
  progressPercent: number;
  allRequiredDone: boolean;
};

/** Shared progress math for all role builders. */
export function computeChecklistProgress(
  items: readonly SuccessChecklistItem[]
): Pick<
  SuccessChecklist,
  'requiredTotal' | 'requiredDone' | 'progressPercent' | 'allRequiredDone'
> {
  const required = items.filter((i) => !i.optional);
  const requiredDone = required.filter((i) => i.done).length;
  const requiredTotal = required.length;
  const progressPercent =
    requiredTotal === 0
      ? 100
      : Math.round((requiredDone / requiredTotal) * 100);
  return {
    requiredTotal,
    requiredDone,
    progressPercent,
    allRequiredDone: requiredDone === requiredTotal,
  };
}

export function finalizeChecklist(
  role: SuccessChecklistRole,
  items: SuccessChecklistItem[]
): SuccessChecklist {
  return {
    role,
    items,
    ...computeChecklistProgress(items),
  };
}

/**
 * Optional helper: filter or annotate by event calendar phase.
 * Default UI shows all phases; this is available for surfaces that want
 * to hide future/past sections.
 */
export function filterChecklistForEventPhase(
  checklist: SuccessChecklist,
  now: Date,
  eventStart: Date,
  eventEnd: Date
): SuccessChecklist {
  const t = now.getTime();
  const start = eventStart.getTime();
  const end = eventEnd.getTime();

  let visible: ChecklistPhase[];
  if (t < start) {
    visible = ['before', 'during', 'after'];
  } else if (t <= end) {
    visible = ['before', 'during', 'after'];
  } else {
    visible = ['before', 'during', 'after'];
  }

  // Keep all phases visible for now (group UI by phase). Filter is a no-op
  // identity so callers can adopt phase-gating later without API churn.
  const items = checklist.items.filter((i) => visible.includes(i.phase));
  return finalizeChecklist(checklist.role, items);
}

/** Morning-brief roles that map onto a success-checklist template. */
export type MorningBriefRoleLike =
  | 'organizer'
  | 'reviewer'
  | 'speaker'
  | 'sponsor'
  | 'volunteer'
  | 'vendor'
  | 'attendee';

/**
 * Map morning-brief role → success checklist role.
 * reviewer / volunteer / vendor have no dedicated template (return null).
 */
export function morningBriefRoleToSuccessRole(
  role: MorningBriefRoleLike
): SuccessChecklistRole | null {
  switch (role) {
    case 'organizer':
      return 'organizer';
    case 'speaker':
      return 'speaker';
    case 'sponsor':
      return 'sponsor';
    case 'attendee':
      return 'attendee';
    case 'reviewer':
    case 'volunteer':
    case 'vendor':
      return null;
    default:
      return null;
  }
}

export function hasTimestamp(value: Date | string | null | undefined): boolean {
  if (value == null) return false;
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  return String(value).trim().length > 0;
}

export function presentText(value: string | null | undefined): boolean {
  return (value?.trim() ?? '').length > 0;
}
