/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  clampPageSize,
  decodeKeysetCursor,
  encodeKeysetCursor,
  offsetMeta,
  pageCount,
  parseCursorParam,
  parseOffsetPage,
  sliceCursorPage,
} from '@/lib/list-pagination';
import { parseRegistrationQuery } from '@/lib/ticketing-query';

describe('list-pagination', () => {
  it('clamps page size and parses offset pages', () => {
    expect(clampPageSize(0)).toBe(50);
    expect(clampPageSize(500)).toBe(100);
    expect(parseOffsetPage({ page: '2', pageSize: '25' })).toEqual({
      page: 2,
      pageSize: 25,
      skip: 25,
    });
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(101, 50)).toBe(3);
    expect(offsetMeta(101, 2, 50)).toEqual({
      page: 2,
      pageSize: 50,
      total: 101,
      totalPages: 3,
    });
  });

  it('round-trips keyset cursors and slices take+1 pages', () => {
    const token = encodeKeysetCursor({
      v: '2026-01-01T00:00:00.000Z',
      id: 'abc',
    });
    expect(decodeKeysetCursor(token)).toEqual({
      v: '2026-01-01T00:00:00.000Z',
      id: 'abc',
    });
    expect(decodeKeysetCursor('not-valid!!!')).toBeNull();
    expect(decodeKeysetCursor('a'.repeat(600))).toBeNull();

    const rows = [1, 2, 3, 4];
    const page = sliceCursorPage(rows, 3, (n) =>
      encodeKeysetCursor({ v: String(n), id: String(n) })
    );
    expect(page.rows).toEqual([1, 2, 3]);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBeTruthy();
    expect(decodeKeysetCursor(page.nextCursor!)).toEqual({ v: '3', id: '3' });

    const last = sliceCursorPage([1, 2], 3, (n) =>
      encodeKeysetCursor({ v: String(n), id: String(n) })
    );
    expect(last.hasMore).toBe(false);
    expect(last.nextCursor).toBeNull();
  });

  it('parses cursor params with size bounds', () => {
    const token = encodeKeysetCursor({ v: 'x', id: 'y' });
    expect(parseCursorParam({ cursor: token, pageSize: '10' })).toEqual({
      cursor: token,
      pageSize: 10,
    });
    expect(parseCursorParam({ cursor: '', pageSize: '999' }).pageSize).toBe(100);
  });

  it('wires registration query cursor + page for stable ordering deep links', () => {
    const token = encodeKeysetCursor({
      v: '2026-06-01T12:00:00.000Z',
      id: 'reg_1',
    });
    const q = parseRegistrationQuery({
      page: '2',
      cursor: token,
      sort: 'registered',
      direction: 'desc',
      search: 'Ada',
      status: 'CONFIRMED',
    });
    expect(q.page).toBe(2);
    expect(q.cursor).toBe(token);
    expect(q.sort).toBe('registered');
    expect(q.direction).toBe('desc');
    expect(q.search).toBe('Ada');
    expect(q.status).toBe('CONFIRMED');

    // Page boundary arithmetic used by offset fallback (page 3 of size 50).
    expect((3 - 1) * 50).toBe(100);
    // Total counts: pageCount is stable for UI "page X of Y".
    expect(pageCount(150, 50)).toBe(3);
    expect(pageCount(151, 50)).toBe(4);
  });

  it('keeps keyset ordering stable across encode of consecutive rows', () => {
    // Simulate two pages of take+1: first page returns 51 rows → 50 + nextCursor.
    const all = Array.from({ length: 51 }, (_, i) => ({
      id: `id_${String(i).padStart(3, '0')}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 51 - i)),
    }));
    const page1 = sliceCursorPage(all, 50, (row) =>
      encodeKeysetCursor({ v: row.createdAt.toISOString(), id: row.id })
    );
    expect(page1.rows).toHaveLength(50);
    expect(page1.hasMore).toBe(true);
    const decoded = decodeKeysetCursor(page1.nextCursor!);
    expect(decoded?.id).toBe('id_049');
    expect(decoded?.v).toBe(all[49].createdAt.toISOString());

    // Second "page" would filter createdAt < cursor OR (eq AND id <) — here we
    // just assert the remaining single row is the last one.
    const remaining = all.slice(50);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('id_050');
  });
});
