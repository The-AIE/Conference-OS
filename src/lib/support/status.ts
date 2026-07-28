/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * SupportCase status lifecycle helpers (#878).
 * Happy path: OPEN → PENDING → RESOLVED → CLOSED.
 * RESOLVED/CLOSED may reopen to OPEN; PENDING may return to OPEN.
 */

export const SUPPORT_CASE_STATUSES = [
  'OPEN',
  'PENDING',
  'RESOLVED',
  'CLOSED',
] as const;

export type SupportCaseStatusValue = (typeof SUPPORT_CASE_STATUSES)[number];

export const SUPPORT_CASE_STATUS_LABELS: Record<
  SupportCaseStatusValue,
  string
> = {
  OPEN: 'Open',
  PENDING: 'Pending',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};

/** Allowed transitions from each status (excludes self). */
const ALLOWED_TRANSITIONS: Record<
  SupportCaseStatusValue,
  readonly SupportCaseStatusValue[]
> = {
  OPEN: ['PENDING', 'RESOLVED', 'CLOSED'],
  PENDING: ['OPEN', 'RESOLVED', 'CLOSED'],
  RESOLVED: ['OPEN', 'CLOSED'],
  CLOSED: ['OPEN'],
};

export function isSupportCaseStatus(
  value: string | null | undefined
): value is SupportCaseStatusValue {
  return (
    typeof value === 'string' &&
    (SUPPORT_CASE_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Whether moving from `from` to `to` is allowed.
 * Same status is treated as a no-op (allowed but callers should skip write).
 */
export function canTransitionSupportCaseStatus(
  from: string,
  to: string
): boolean {
  if (!isSupportCaseStatus(from) || !isSupportCaseStatus(to)) return false;
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** Next statuses the assignee may pick from `from` (excludes current). */
export function nextSupportCaseStatuses(
  from: string
): SupportCaseStatusValue[] {
  if (!isSupportCaseStatus(from)) return [];
  return [...ALLOWED_TRANSITIONS[from]];
}

/**
 * Fields to apply when landing on `to` (resolvedAt stamp / clear).
 * Pure — does not write the DB.
 */
export function supportCaseStatusSideEffects(
  to: SupportCaseStatusValue,
  now: Date = new Date()
): { resolvedAt: Date | null } {
  if (to === 'RESOLVED' || to === 'CLOSED') {
    return { resolvedAt: now };
  }
  return { resolvedAt: null };
}
