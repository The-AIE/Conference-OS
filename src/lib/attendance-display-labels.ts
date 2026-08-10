/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * User-facing labels for the organizer Session attendance screen (#1214).
 *
 * Maps enum/API values to plain language for non-technical organizers.
 * Values stay as stored; only display strings change.
 */

/** Attendance evidence kinds used on the record/correct forms. */
export const ATTENDANCE_TYPE_VALUES = [
  'ENTRY_SCAN',
  'EXIT_SCAN',
  'CHECKPOINT',
  'MANUAL',
] as const;

export type AttendanceTypeValue = (typeof ATTENDANCE_TYPE_VALUES)[number];

const ATTENDANCE_TYPE_LABELS: Record<AttendanceTypeValue, string> = {
  ENTRY_SCAN: 'Arrived (scan badge)',
  EXIT_SCAN: 'Left (scan badge)',
  CHECKPOINT: 'Mid-session check',
  MANUAL: 'Manual entry (lost badge, device issue, etc.)',
};

/** Exception kinds from detectors (#520). */
export const EXCEPTION_KIND_VALUES = [
  'OVERLAP',
  'DUPLICATE',
  'SCAN_AND_LEAVE',
  'LATE_ENTRY',
  'EARLY_EXIT',
  'IMPOSSIBLE',
  'SIGNUP_NO_SCAN',
] as const;

export type ExceptionKindValue = (typeof EXCEPTION_KIND_VALUES)[number];

const EXCEPTION_KIND_LABELS: Record<ExceptionKindValue, string> = {
  OVERLAP: 'In two sessions at once',
  DUPLICATE: 'Scanned twice',
  SCAN_AND_LEAVE: 'Left right after scanning in',
  LATE_ENTRY: 'Arrived late',
  EARLY_EXIT: 'Left early',
  IMPOSSIBLE: 'Impossible timing',
  SIGNUP_NO_SCAN: 'Signed up but never scanned',
};

/** Exception queue status filter values. */
export const EXCEPTION_STATUS_VALUES = [
  'OPEN',
  'RESOLVED',
  'DISMISSED',
  'ALL',
] as const;

export type ExceptionStatusFilterValue =
  (typeof EXCEPTION_STATUS_VALUES)[number];

const EXCEPTION_STATUS_LABELS: Record<ExceptionStatusFilterValue, string> = {
  OPEN: 'Open',
  RESOLVED: 'Resolved',
  DISMISSED: 'Dismissed',
  ALL: 'All',
};

/**
 * Human label for an attendance type enum value.
 * Unknown values fall back to a readable form of the raw value.
 */
export function attendanceTypeLabel(value: string): string {
  if (value in ATTENDANCE_TYPE_LABELS) {
    return ATTENDANCE_TYPE_LABELS[value as AttendanceTypeValue];
  }
  return humanizeFallback(value);
}

/**
 * Human label for an exception kind enum value.
 * Unknown values fall back to a readable form of the raw value.
 */
export function exceptionKindLabel(value: string): string {
  if (value in EXCEPTION_KIND_LABELS) {
    return EXCEPTION_KIND_LABELS[value as ExceptionKindValue];
  }
  return humanizeFallback(value);
}

/**
 * Human label for an exception status (or filter "ALL").
 * Unknown values fall back to a readable form of the raw value.
 */
export function exceptionStatusLabel(value: string): string {
  if (value in EXCEPTION_STATUS_LABELS) {
    return EXCEPTION_STATUS_LABELS[value as ExceptionStatusFilterValue];
  }
  return humanizeFallback(value);
}

/** Options for attendance-type `<select>` controls (value + label). */
export function attendanceTypeOptions(): ReadonlyArray<{
  value: AttendanceTypeValue;
  label: string;
}> {
  return ATTENDANCE_TYPE_VALUES.map((value) => ({
    value,
    label: ATTENDANCE_TYPE_LABELS[value],
  }));
}

/** Options for exception status filter chips. */
export function exceptionStatusOptions(): ReadonlyArray<{
  value: ExceptionStatusFilterValue;
  label: string;
}> {
  return EXCEPTION_STATUS_VALUES.map((value) => ({
    value,
    label: EXCEPTION_STATUS_LABELS[value],
  }));
}

/**
 * Last-resort display for unmapped enum-like tokens:
 * `SCAN_AND_LEAVE` → `Scan and leave`.
 */
function humanizeFallback(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return 'Unknown';
  const words = trimmed
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (words.length === 0) return trimmed;
  return words
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}
