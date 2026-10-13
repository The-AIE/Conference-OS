/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
  getSiteFooterLegalOverride,
  getSiteFooterOverride,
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
    await expect(getSiteFooterOverride()).resolves.toBeNull();
    await expect(getSiteFooterLegalOverride()).resolves.toBeNull();
  });

  it('preserves an explicitly empty configuration when rows are all hidden', async () => {
    mocks.findMany.mockResolvedValue([hiddenRow()]);

    await expect(getSiteHeaderNav()).resolves.toEqual([]);
    await expect(getSiteFooterEventsLinks()).resolves.toEqual([]);
    await expect(getSiteFooterLegalLinks()).resolves.toEqual([]);
    await expect(getEventHeaderNavOverride('evt_1')).resolves.toEqual([]);
    await expect(getEventFooterOverride('evt_1')).resolves.toEqual([]);
    await expect(getSiteFooterOverride()).resolves.toEqual([]);
    await expect(getSiteFooterLegalOverride()).resolves.toEqual([]);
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
    await expect(getSiteFooterOverride()).resolves.toBeNull();
    await expect(getSiteFooterLegalOverride()).resolves.toBeNull();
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

describe('getSiteFooterOverride null-vs-rows contract (#2282)', () => {
  it('returns null when zero SITE FOOTER rows exist', async () => {
    mocks.findMany.mockResolvedValue([]);
    await expect(getSiteFooterOverride()).resolves.toBeNull();
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { scope: 'SITE', placement: 'FOOTER' },
      })
    );
  });

  it('returns visible columns in sibling order and drops hidden ones', async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: 'hidden-col',
        label: 'Secret',
        href: '#',
        visible: false,
        external: false,
        order: 0,
        parentId: null,
      },
      {
        id: 'community',
        label: 'Community',
        href: '#',
        visible: true,
        external: false,
        order: 2,
        parentId: null,
      },
      {
        id: 'conference',
        label: 'Conference',
        href: '#',
        visible: true,
        external: false,
        order: 0,
        parentId: null,
      },
      {
        id: 'hidden-link',
        label: 'Hidden link',
        href: '/about',
        visible: false,
        external: false,
        order: 0,
        parentId: 'conference',
      },
      {
        id: 'later',
        label: '2026 Conference',
        href: '/events/all-things-ai-2026',
        visible: true,
        external: false,
        order: 1,
        parentId: 'conference',
      },
      {
        id: 'sooner',
        label: 'All Things AI 2027',
        href: 'https://allthingsai.org/conference',
        visible: true,
        external: false,
        order: 0,
        parentId: 'conference',
      },
      {
        id: 'meetups',
        label: 'Meetups',
        href: 'https://allthingsai.org/meetups',
        visible: true,
        external: false,
        order: 0,
        parentId: 'community',
      },
    ]);

    await expect(getSiteFooterOverride()).resolves.toEqual([
      {
        label: 'Conference',
        children: [
          { href: 'https://allthingsai.org/conference', label: 'All Things AI 2027' },
          { href: '/events/all-things-ai-2026', label: '2026 Conference' },
        ],
      },
      {
        label: 'Community',
        children: [
          { href: 'https://allthingsai.org/meetups', label: 'Meetups' },
        ],
      },
    ]);
  });

  it('returns saved legal links and null when none exist', async () => {
    mocks.findMany.mockResolvedValue([]);
    await expect(getSiteFooterLegalOverride()).resolves.toBeNull();

    mocks.findMany.mockResolvedValue([
      {
        id: 'privacy',
        label: 'Privacy Policy',
        href: 'https://allthingsai.org/privacy-policy',
        visible: true,
        external: false,
        order: 1,
        parentId: null,
      },
      {
        id: 'conduct',
        label: 'Code of Conduct',
        href: 'https://allthingsai.org/code-of-conduct',
        visible: true,
        external: false,
        order: 0,
        parentId: null,
      },
    ]);
    await expect(getSiteFooterLegalOverride()).resolves.toEqual([
      { href: 'https://allthingsai.org/code-of-conduct', label: 'Code of Conduct' },
      { href: 'https://allthingsai.org/privacy-policy', label: 'Privacy Policy' },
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
