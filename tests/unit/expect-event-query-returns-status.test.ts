/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';

import { expectQueryReturnsEventStatus } from '../helpers/expect-event-query-returns-status';

const includeQuery = {
  where: { slug: 'neutral-conf' },
  include: { tracks: { select: { id: true } } },
};

describe('expectQueryReturnsEventStatus', () => {
  it('accepts include with no top-level select and no status omit', () => {
    expectQueryReturnsEventStatus(includeQuery);
  });

  it('accepts an omit that drops a field other than status', () => {
    expectQueryReturnsEventStatus({ ...includeQuery, omit: { description: true } });
  });

  it('rejects a missing query', () => {
    expect(() => expectQueryReturnsEventStatus(undefined)).toThrow(/query object/);
  });

  it('rejects a query with no include', () => {
    expect(() => expectQueryReturnsEventStatus({ where: { slug: 'neutral-conf' } })).toThrow();
  });

  it('rejects a top-level select even when that select names status', () => {
    expect(() =>
      expectQueryReturnsEventStatus({
        ...includeQuery,
        select: { status: true, name: true },
      }),
    ).toThrow();
  });

  it('rejects omit that drops status', () => {
    expect(() =>
      expectQueryReturnsEventStatus({
        ...includeQuery,
        omit: { status: true },
      }),
    ).toThrow();
  });
});
