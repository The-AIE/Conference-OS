/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Server-side sort + filter helpers for the support case queue (#891).
 */

export const SUPPORT_SORT_FIELDS = [
  'number',
  'subject',
  'fromEmail',
  'status',
  'priority',
  'assigneeClerkId',
  'updatedAt',
  'createdAt',
] as const;

export type SupportSortField = (typeof SUPPORT_SORT_FIELDS)[number];
export type SupportSortDir = 'asc' | 'desc';

export function parseSupportSort(
  sort?: string | null,
  dir?: string | null,
): { field: SupportSortField; dir: SupportSortDir } {
  const field = SUPPORT_SORT_FIELDS.includes(sort as SupportSortField)
    ? (sort as SupportSortField)
    : 'updatedAt';
  const direction: SupportSortDir = dir === 'asc' ? 'asc' : 'desc';
  return { field, dir: direction };
}

/** Prisma orderBy for allowed columns (server-side only). */
export function supportCaseOrderBy(
  field: SupportSortField,
  dir: SupportSortDir,
): Record<string, unknown> | Array<Record<string, unknown>> {
  if (field === 'updatedAt' || field === 'createdAt' || field === 'number') {
    return { [field]: dir };
  }
  if (field === 'subject' || field === 'fromEmail' || field === 'status' || field === 'priority' || field === 'assigneeClerkId') {
    return { [field]: dir };
  }
  return { updatedAt: 'desc' };
}

export function toggleSortHref(input: {
  base: string;
  params: URLSearchParams;
  field: SupportSortField;
  currentField: SupportSortField;
  currentDir: SupportSortDir;
}): string {
  const next = new URLSearchParams(input.params);
  next.set('sort', input.field);
  if (input.field === input.currentField) {
    next.set('dir', input.currentDir === 'asc' ? 'desc' : 'asc');
  } else {
    next.set('dir', input.field === 'updatedAt' || input.field === 'createdAt' ? 'desc' : 'asc');
  }
  return `${input.base}?${next.toString()}`;
}

export const SNOOZE_PRESETS_HOURS = [
  { label: '1 hour', hours: 1 },
  { label: '4 hours', hours: 4 },
  { label: 'Tomorrow', hours: 24 },
  { label: '3 days', hours: 72 },
  { label: '1 week', hours: 168 },
] as const;
