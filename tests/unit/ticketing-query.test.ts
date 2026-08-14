/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { pageCount } from '@/lib/list-pagination';
import {
  parseDiscountCodeQuery,
  parseRegistrationQuery,
} from '@/lib/ticketing-query';

describe('ticketing list query parsing', () => {
  it('accepts registration sort, filter, paging, and code drill-down values', () => {
    expect(
      parseRegistrationQuery({
        page: '3',
        sort: 'amount',
        direction: 'asc',
        search: '  Ada  ',
        status: 'CHECKED_IN',
        codeId: 'code_123',
      })
    ).toEqual({
      page: 3,
      cursor: null,
      sort: 'amount',
      direction: 'asc',
      search: 'Ada',
      status: 'CHECKED_IN',
      codeId: 'code_123',
    });
  });

  it('falls back safely instead of passing arbitrary sort or status input', () => {
    expect(
      parseRegistrationQuery({
        page: '-4',
        sort: 'createdAt; DROP TABLE Registration',
        direction: 'sideways',
        status: 'OWNER',
      })
    ).toEqual({
      page: 1,
      cursor: null,
      sort: 'registered',
      direction: 'desc',
      search: '',
      status: 'all',
    });
  });

  it('accepts only the bounded discount-code query allowlist', () => {
    const longSearch = `  ${'A'.repeat(150)}  `;
    expect(
      parseDiscountCodeQuery({
        page: ['2', '9'],
        sort: 'uses',
        direction: 'asc',
        search: longSearch,
        codeId: 'discount_1',
      })
    ).toEqual({
      page: 2,
      sort: 'uses',
      direction: 'asc',
      search: 'A'.repeat(120),
      codeId: 'discount_1',
    });
  });

  it('always provides at least one page', () => {
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(101, 50)).toBe(3);
  });
});
