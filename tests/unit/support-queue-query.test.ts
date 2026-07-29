/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  parseSupportSort,
  supportCaseOrderBy,
  toggleSortHref,
} from '@/lib/support/queue-query';

describe('support queue query (#891)', () => {
  it('defaults sort to updatedAt desc', () => {
    expect(parseSupportSort(null, null)).toEqual({
      field: 'updatedAt',
      dir: 'desc',
    });
  });

  it('accepts allowed sort fields only', () => {
    expect(parseSupportSort('subject', 'asc')).toEqual({
      field: 'subject',
      dir: 'asc',
    });
    expect(parseSupportSort('evil', 'asc').field).toBe('updatedAt');
  });

  it('builds prisma orderBy for allowed columns', () => {
    expect(supportCaseOrderBy('number', 'asc')).toEqual({ number: 'asc' });
    expect(supportCaseOrderBy('priority', 'desc')).toEqual({
      priority: 'desc',
    });
  });

  it('toggles sort direction in href', () => {
    const href = toggleSortHref({
      base: '/support',
      params: new URLSearchParams('status=open'),
      field: 'subject',
      currentField: 'subject',
      currentDir: 'asc',
    });
    expect(href).toContain('sort=subject');
    expect(href).toContain('dir=desc');
  });
});
