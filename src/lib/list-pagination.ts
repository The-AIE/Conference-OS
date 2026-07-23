/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 *
 * Shared list pagination for organizer/public collection views (#450).
 * Prefer server-side pagination via searchParams; use cursor (keyset) on
 * large tables (registrations, broadcast recipients). Never load unbounded
 * collections into the client for filter/sort.
 */

export const DEFAULT_LIST_PAGE_SIZE = 50;
export const MAX_LIST_PAGE_SIZE = 100;
/** Registrations + broadcast recipient pickers. */
export const CURSOR_LIST_PAGE_SIZE = 50;

export type SearchParamsRecord = Record<
  string,
  string | string[] | undefined
>;

export type SortDirection = 'asc' | 'desc';

export interface OffsetPageQuery {
  page: number;
  pageSize: number;
  skip: number;
}

export interface CursorPageQuery {
  cursor: string | null;
  pageSize: number;
}

export interface OffsetPageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface CursorPageMeta {
  pageSize: number;
  /** Total matching rows when cheap to compute; null when only hasMore is known. */
  total: number | null;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface CursorPageResult<T> {
  rows: T[];
  pageSize: number;
  total: number | null;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface OffsetPageResult<T> {
  rows: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** Opaque keyset cursor payload (JSON → base64url). */
export interface KeysetCursor {
  /** Primary sort value as string (ISO date, number string, or text). */
  v: string | null;
  /** Tie-breaker row id. */
  id: string;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function pageCount(total: number, pageSize: number): number {
  if (total <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

export function clampPageSize(
  raw: number | undefined,
  fallback: number = DEFAULT_LIST_PAGE_SIZE,
  max: number = MAX_LIST_PAGE_SIZE
): number {
  if (!Number.isSafeInteger(raw) || (raw ?? 0) < 1) return fallback;
  return Math.min(max, Math.max(1, raw as number));
}

export function parseOffsetPage(
  input: SearchParamsRecord,
  options?: {
    defaultPageSize?: number;
    maxPageSize?: number;
    pageKey?: string;
    pageSizeKey?: string;
  }
): OffsetPageQuery {
  const pageKey = options?.pageKey ?? 'page';
  const pageSizeKey = options?.pageSizeKey ?? 'pageSize';
  const pageRaw = Number.parseInt(first(input[pageKey]) ?? '', 10);
  const sizeRaw = Number.parseInt(first(input[pageSizeKey]) ?? '', 10);
  const page = Number.isSafeInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const pageSize = clampPageSize(
    sizeRaw,
    options?.defaultPageSize ?? DEFAULT_LIST_PAGE_SIZE,
    options?.maxPageSize ?? MAX_LIST_PAGE_SIZE
  );
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export function parseCursorParam(
  input: SearchParamsRecord,
  options?: {
    defaultPageSize?: number;
    maxPageSize?: number;
    cursorKey?: string;
    pageSizeKey?: string;
  }
): CursorPageQuery {
  const cursorKey = options?.cursorKey ?? 'cursor';
  const pageSizeKey = options?.pageSizeKey ?? 'pageSize';
  const cursorRaw = first(input[cursorKey])?.trim() || null;
  const sizeRaw = Number.parseInt(first(input[pageSizeKey]) ?? '', 10);
  const pageSize = clampPageSize(
    sizeRaw,
    options?.defaultPageSize ?? CURSOR_LIST_PAGE_SIZE,
    options?.maxPageSize ?? MAX_LIST_PAGE_SIZE
  );
  // Reject obviously oversized / non-base64 cursor strings early.
  const cursor =
    cursorRaw && cursorRaw.length > 0 && cursorRaw.length <= 512
      ? cursorRaw
      : null;
  return { cursor, pageSize };
}

export function encodeKeysetCursor(payload: KeysetCursor): string {
  const json = JSON.stringify({ v: payload.v, id: payload.id });
  return Buffer.from(json, 'utf8').toString('base64url');
}

export function decodeKeysetCursor(token: string | null | undefined): KeysetCursor | null {
  if (!token || token.length > 512) return null;
  try {
    const json = Buffer.from(token, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as { v?: unknown; id?: unknown };
    if (typeof parsed.id !== 'string' || !parsed.id || parsed.id.length > 64) {
      return null;
    }
    const v =
      parsed.v === null || parsed.v === undefined
        ? null
        : typeof parsed.v === 'string'
          ? parsed.v.slice(0, 200)
          : null;
    return { v, id: parsed.id };
  } catch {
    return null;
  }
}

/**
 * take+1 pattern: fetch pageSize+1 rows; if extra exists, drop it and set hasMore.
 */
export function sliceCursorPage<T>(
  rowsPlusOne: T[],
  pageSize: number,
  encodeNext: (lastRow: T) => string
): { rows: T[]; hasMore: boolean; nextCursor: string | null } {
  const hasMore = rowsPlusOne.length > pageSize;
  const rows = hasMore ? rowsPlusOne.slice(0, pageSize) : rowsPlusOne;
  const last = rows[rows.length - 1];
  const nextCursor = hasMore && last !== undefined ? encodeNext(last) : null;
  return { rows, hasMore, nextCursor };
}

export function offsetMeta(
  total: number,
  page: number,
  pageSize: number
): OffsetPageMeta {
  const totalPages = pageCount(total, pageSize);
  const safePage = Math.min(Math.max(1, page), totalPages);
  return { page: safePage, pageSize, total, totalPages };
}

export function boundedText(
  value: string | undefined,
  maxLength: number
): string {
  return (value ?? '').trim().slice(0, maxLength);
}

export function parseSortDirection(
  value: string | undefined,
  fallback: SortDirection = 'desc'
): SortDirection {
  return value === 'asc' || value === 'desc' ? value : fallback;
}
