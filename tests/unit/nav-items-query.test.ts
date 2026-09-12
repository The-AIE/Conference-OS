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
  getEventFooterOverride,
  getEventHeaderNavOverride,
  getSiteFooterEventsLinks,
  getSiteFooterLegalLinks,
  getSiteHeaderNav,
  getSiteParentBarNav,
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
    await expect(getEventFooterOverride('evt_1')).resolves.toBeNull();
  });

  it('preserves an explicitly empty configuration when rows are all hidden', async () => {
    mocks.findMany.mockResolvedValue([hiddenRow()]);

    await expect(getSiteHeaderNav()).resolves.toEqual([]);
    await expect(getSiteFooterEventsLinks()).resolves.toEqual([]);
    await expect(getSiteFooterLegalLinks()).resolves.toEqual([]);
    await expect(getEventHeaderNavOverride('evt_1')).resolves.toEqual([]);
    await expect(getEventFooterOverride('evt_1')).resolves.toEqual([]);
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
    await expect(getEventFooterOverride('evt_1')).resolves.toBeNull();
  });
});

describe('getEventFooterOverride null-vs-rows contract (#1232)', () => {
  it('returns null when zero EVENT FOOTER rows exist', async () => {
    mocks.findMany.mockResolvedValue([]);
    await expect(getEventFooterOverride('evt_1')).resolves.toBeNull();
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { scope: 'EVENT', placement: 'FOOTER', eventId: 'evt_1' },
      })
    );
  });

  it('returns a column tree when FOOTER rows exist', async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: 'col',
        label: 'Conference',
        href: '#',
        visible: true,
        external: false,
        order: 0,
        parentId: null,
      },
      {
        id: 'link',
        label: 'Schedule',
        href: '/events/demo/schedule',
        visible: true,
        external: false,
        order: 0,
        parentId: 'col',
      },
    ]);

    await expect(getEventFooterOverride('evt_1')).resolves.toEqual([
      {
        label: 'Conference',
        children: [{ href: '/events/demo/schedule', label: 'Schedule' }],
      },
    ]);
  });
});

describe('parent site bar read (#1983)', () => {
  it('returns null with no PARENT_BAR rows (or a failed read) so the shell falls back to the site header links', async () => {
    mocks.findMany.mockResolvedValue([]);
    await expect(getSiteParentBarNav()).resolves.toBeNull();
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { scope: 'SITE', placement: 'PARENT_BAR' } })
    );

    mocks.findMany.mockRejectedValue(new Error('db down'));
    await expect(getSiteParentBarNav()).resolves.toBeNull();
  });

  it('builds the one-level tree from configured rows', async () => {
    mocks.findMany.mockResolvedValue([
      { id: 'g', label: 'About', href: '#', visible: true, external: false, order: 0, parentId: null },
      { id: 'c', label: 'Our Story', href: 'https://brand.example.org/about', visible: true, external: true, order: 0, parentId: 'g' },
      { id: 'n', label: 'News', href: 'https://brand.example.org/newsletter', visible: true, external: true, order: 1, parentId: null },
    ]);
    await expect(getSiteParentBarNav()).resolves.toEqual([
      { label: 'About', children: [{ href: 'https://brand.example.org/about', label: 'Our Story', external: true }] },
      { href: 'https://brand.example.org/newsletter', label: 'News', external: true },
    ]);
  });
});
