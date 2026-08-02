/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SITE_FOOTER_EVENTS_LINKS,
  DEFAULT_SITE_FOOTER_LEGAL_LINKS,
  DEFAULT_SITE_HEADER_LINKS,
  type NavItemRow,
} from '@/lib/nav-items';

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    navItem: {
      findMany: mocks.findMany,
    },
  },
}));

import {
  getEventHeaderNavOverride,
  getSiteFooterEventsLinks,
  getSiteFooterLegalLinks,
  getSiteHeaderNav,
} from '@/lib/nav-items-query';

function hiddenRow(): NavItemRow {
  return {
    id: 'hidden',
    label: 'Hidden',
    href: '/news',
    visible: false,
    external: false,
    order: 0,
    parentId: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('navigation read fallbacks', () => {
  it('uses shipped defaults only when no configuration rows exist', async () => {
    mocks.findMany.mockResolvedValue([]);

    await expect(getSiteHeaderNav()).resolves.toEqual(DEFAULT_SITE_HEADER_LINKS);
    await expect(getSiteFooterEventsLinks()).resolves.toEqual(
      DEFAULT_SITE_FOOTER_EVENTS_LINKS
    );
    await expect(getSiteFooterLegalLinks()).resolves.toEqual(
      DEFAULT_SITE_FOOTER_LEGAL_LINKS
    );
    await expect(getEventHeaderNavOverride('evt_1')).resolves.toBeNull();
  });

  it('preserves an explicitly empty configuration when rows are all hidden', async () => {
    mocks.findMany.mockResolvedValue([hiddenRow()]);

    await expect(getSiteHeaderNav()).resolves.toEqual([]);
    await expect(getSiteFooterEventsLinks()).resolves.toEqual([]);
    await expect(getSiteFooterLegalLinks()).resolves.toEqual([]);
    await expect(getEventHeaderNavOverride('evt_1')).resolves.toEqual([]);
  });

  it('fails soft to shipped defaults when the database read fails', async () => {
    mocks.findMany.mockRejectedValue(new Error('database offline'));

    await expect(getSiteHeaderNav()).resolves.toEqual(DEFAULT_SITE_HEADER_LINKS);
    await expect(getSiteFooterEventsLinks()).resolves.toEqual(
      DEFAULT_SITE_FOOTER_EVENTS_LINKS
    );
    await expect(getSiteFooterLegalLinks()).resolves.toEqual(
      DEFAULT_SITE_FOOTER_LEGAL_LINKS
    );
    await expect(getEventHeaderNavOverride('evt_1')).resolves.toBeNull();
  });
});
