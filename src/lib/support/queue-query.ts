/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Server-side sort + filter helpers for the support case queue (#891).
 */

import {
  SUPPORT_CASE_STATUS_LABELS,
  isSupportCaseStatus,
  type SupportCaseStatusValue,
} from '@/lib/support/status';

const SUPPORT_SORT_FIELDS = [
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

export const SUPPORT_PRIORITY_FILTERS = [
  'all',
  'LOW',
  'NORMAL',
  'HIGH',
  'URGENT',
  'HIGH_OR_URGENT',
] as const;

export type SupportPriorityFilter =
  (typeof SUPPORT_PRIORITY_FILTERS)[number];

export const SUPPORT_SLA_FILTERS = [
  'all',
  'breached',
  'not_breached',
] as const;

export type SupportSlaFilter = (typeof SUPPORT_SLA_FILTERS)[number];

export type SupportStatusFilter = 'open' | 'all' | SupportCaseStatusValue;
export type SupportSnoozedFilter = 'hide' | 'only' | 'all';

export type SupportSavedViewFilterState = {
  queue?: string;
  status?: string;
  assignee?: string;
  tag?: string;
  snoozed?: string;
  priority?: string;
  sla?: string;
};

export type SupportSavedViewSortState = {
  field?: string;
  dir?: string;
};

export type SupportListQueryValue = string | string[] | undefined;

export type SupportListQueryParams = {
  queue?: SupportListQueryValue;
  status?: SupportListQueryValue;
  assignee?: SupportListQueryValue;
  tag?: SupportListQueryValue;
  snoozed?: SupportListQueryValue;
  priority?: SupportListQueryValue;
  sla?: SupportListQueryValue;
  sort?: SupportListQueryValue;
  dir?: SupportListQueryValue;
  view?: SupportListQueryValue;
};

export type SupportListState = {
  queue: string;
  status: SupportStatusFilter;
  assignee: string;
  tag: string;
  snoozed: SupportSnoozedFilter;
  priority: SupportPriorityFilter;
  sla: SupportSlaFilter;
  sort: SupportSortField;
  dir: SupportSortDir;
};

/** Match URLSearchParams.get(): for a repeated page query key, use its first value. */
export function normalizeSupportListQueryValue(
  value: SupportListQueryValue,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function parseSupportPriorityFilter(
  value?: string | null,
): SupportPriorityFilter {
  return SUPPORT_PRIORITY_FILTERS.includes(value as SupportPriorityFilter)
    ? (value as SupportPriorityFilter)
    : 'all';
}

export function parseSupportSlaFilter(
  value?: string | null,
): SupportSlaFilter {
  return SUPPORT_SLA_FILTERS.includes(value as SupportSlaFilter)
    ? (value as SupportSlaFilter)
    : 'all';
}

function parseSupportStatusFilter(value?: string | null): SupportStatusFilter {
  if (value === 'all' || value === 'open') return value;
  return isSupportCaseStatus(value) ? value : 'open';
}

function parseSupportSnoozedFilter(
  value?: string | null,
): SupportSnoozedFilter {
  return value === 'only' || value === 'all' ? value : 'hide';
}

/**
 * Hydrate a saved view, then let explicit URL values override matching keys.
 * Empty URL values are explicit too and safely fall back through the parsers.
 */
export function resolveSupportListState(
  query: SupportListQueryParams,
  savedFilters: SupportSavedViewFilterState = {},
  savedSort: SupportSavedViewSortState = {},
): SupportListState {
  const value = (key: keyof SupportSavedViewFilterState, fallback: string) => {
    const queryValue = normalizeSupportListQueryValue(query[key]);
    return (queryValue !== undefined ? queryValue : savedFilters[key]) ?? fallback;
  };

  const querySort = normalizeSupportListQueryValue(query.sort);
  const queryDir = normalizeSupportListQueryValue(query.dir);

  const parsedSort = parseSupportSort(
    querySort !== undefined ? querySort : savedSort.field,
    queryDir !== undefined ? queryDir : savedSort.dir,
  );

  return {
    queue: value('queue', 'all').trim() || 'all',
    status: parseSupportStatusFilter(value('status', 'open').trim()),
    assignee: value('assignee', 'all').trim() || 'all',
    tag: value('tag', '').trim(),
    snoozed: parseSupportSnoozedFilter(value('snoozed', 'hide').trim()),
    priority: parseSupportPriorityFilter(value('priority', 'all').trim()),
    sla: parseSupportSlaFilter(value('sla', 'all').trim()),
    sort: parsedSort.field,
    dir: parsedSort.dir,
  };
}

/** Fully materialize the current state for the next interaction. */
export function supportListSearchParams(
  state: SupportListState,
): URLSearchParams {
  const params = new URLSearchParams();
  params.set('queue', state.queue);
  params.set('status', state.status);
  params.set('assignee', state.assignee);
  if (state.tag) params.set('tag', state.tag);
  params.set('snoozed', state.snoozed);
  params.set('priority', state.priority);
  params.set('sla', state.sla);
  params.set('sort', state.sort);
  params.set('dir', state.dir);
  return params;
}

export function supportListHref(
  slug: string,
  state: SupportListState,
  overrides: Partial<SupportListState> = {},
): string {
  const next = { ...state, ...overrides };
  return `/organizer/events/${slug}/support?${supportListSearchParams(next).toString()}`;
}

export function hasActiveSupportListFilters(state: SupportListState): boolean {
  return (
    state.queue !== 'all' ||
    state.status !== 'open' ||
    state.assignee !== 'all' ||
    Boolean(state.tag) ||
    state.snoozed !== 'hide' ||
    state.priority !== 'all' ||
    state.sla !== 'all'
  );
}

export function describeSupportListFilters(
  state: SupportListState,
  labels: { queue?: string; assignee?: string } = {},
): string[] {
  const descriptions: string[] = [];
  if (labels.queue) descriptions.push(`Queue: ${labels.queue}`);
  descriptions.push(
    state.status === 'open'
      ? 'Status: Open + Pending'
      : state.status === 'all'
        ? 'Status: All'
        : `Status: ${SUPPORT_CASE_STATUS_LABELS[state.status]}`,
  );
  if (state.assignee === 'unassigned') {
    descriptions.push('Assignee: Unassigned');
  } else if (state.assignee !== 'all') {
    descriptions.push(`Assignee: ${labels.assignee ?? state.assignee}`);
  }
  if (state.tag) descriptions.push(`Tag: ${state.tag}`);
  if (state.snoozed !== 'hide') {
    descriptions.push(
      state.snoozed === 'only' ? 'Snoozed: Only' : 'Snoozed: Included',
    );
  }
  if (state.priority !== 'all') {
    descriptions.push(
      state.priority === 'HIGH_OR_URGENT'
        ? 'Priority: HIGH + URGENT'
        : `Priority: ${state.priority}`,
    );
  }
  if (state.sla !== 'all') {
    descriptions.push(
      state.sla === 'breached' ? 'SLA: Breached' : 'SLA: Not breached',
    );
  }
  return descriptions;
}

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
