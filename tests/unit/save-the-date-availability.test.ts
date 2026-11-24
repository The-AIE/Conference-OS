/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { EventStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { acceptsSaveTheDateSignups } from '@/lib/save-the-date-availability';

// Every EventStatus value must be listed here. A new enum value fails this
// test until its save-the-date behavior is decided. Open is exactly
// COMING_SOON and PUBLISHED.
const EXPECTED: Record<EventStatus, boolean> = {
  DRAFT: false,
  COMING_SOON: true,
  PUBLISHED: true,
  CANCELLED: false,
  COMPLETED: false,
};

describe('acceptsSaveTheDateSignups', () => {
  it('covers every EventStatus value', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.values(EventStatus).sort());
  });

  it.each(Object.values(EventStatus))('decides %s', (status) => {
    expect(acceptsSaveTheDateSignups(status)).toBe(EXPECTED[status]);
  });

  it('fails closed when the status is missing', () => {
    expect(acceptsSaveTheDateSignups(undefined)).toBe(false);
    expect(acceptsSaveTheDateSignups(null)).toBe(false);
  });
});
