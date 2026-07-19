/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { RegistrationStatus } from '@prisma/client';

export const REGISTRATION_PAGE_SIZE = 50;
export const DISCOUNT_CODE_PAGE_SIZE = 25;

export const REGISTRATION_SORTS = [
  'name',
  'email',
  'ticket',
  'status',
  'amount',
  'registered',
  'checked-in',
] as const;

export const DISCOUNT_CODE_SORTS = [
  'code',
  'uses',
  'revenue',
  'expiry',
  'created',
] as const;

export type RegistrationSort = (typeof REGISTRATION_SORTS)[number];
export type DiscountCodeSort = (typeof DISCOUNT_CODE_SORTS)[number];
export type SortDirection = 'asc' | 'desc';
export type SearchParamsRecord = Record<
  string,
  string | string[] | undefined
>;

export interface RegistrationQuery {
  page: number;
  sort: RegistrationSort;
  direction: SortDirection;
  search: string;
  status: RegistrationStatus | 'all';
  codeId?: string;
}

export interface DiscountCodeQuery {
  page: number;
  sort: DiscountCodeSort;
  direction: SortDirection;
  search: string;
  codeId?: string;
}

const REGISTRATION_STATUSES = new Set<RegistrationStatus>([
  'PENDING',
  'GROUP_RESERVED',
  'CONFIRMED',
  'CANCELLED',
  'CHECKED_IN',
]);

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function boundedText(value: string | undefined, maxLength: number): string {
  return (value ?? '').trim().slice(0, maxLength);
}

function parsePage(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
}

function parseDirection(
  value: string | undefined,
  fallback: SortDirection
): SortDirection {
  return value === 'asc' || value === 'desc' ? value : fallback;
}

export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function parseRegistrationQuery(
  input: SearchParamsRecord
): RegistrationQuery {
  const sortCandidate = first(input.sort);
  const sort = REGISTRATION_SORTS.includes(
    sortCandidate as RegistrationSort
  )
    ? (sortCandidate as RegistrationSort)
    : 'registered';
  const statusCandidate = first(input.status);
  const status = REGISTRATION_STATUSES.has(
    statusCandidate as RegistrationStatus
  )
    ? (statusCandidate as RegistrationStatus)
    : 'all';
  const codeId = boundedText(first(input.codeId), 64);

  return {
    page: parsePage(first(input.page)),
    sort,
    direction: parseDirection(first(input.direction), 'desc'),
    search: boundedText(first(input.search), 120),
    status,
    ...(codeId ? { codeId } : {}),
  };
}

export function parseDiscountCodeQuery(
  input: SearchParamsRecord
): DiscountCodeQuery {
  const sortCandidate = first(input.sort);
  const sort = DISCOUNT_CODE_SORTS.includes(
    sortCandidate as DiscountCodeSort
  )
    ? (sortCandidate as DiscountCodeSort)
    : 'created';
  const codeId = boundedText(first(input.codeId), 64);

  return {
    page: parsePage(first(input.page)),
    sort,
    direction: parseDirection(first(input.direction), 'desc'),
    search: boundedText(first(input.search), 120),
    ...(codeId ? { codeId } : {}),
  };
}
