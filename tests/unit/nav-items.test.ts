/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ataiFooterColumnsAsNavGroups } from '@/lib/atai-site-chrome';
import {
  buildNavTree,
  defaultEventFooterFlatLinks,
  defaultEventFooterNav,
  flattenToLinks,
  hasRenderedNavHref,
  isSeededNavItemId,
  rowsAreSeededDefaults,
  seedRowsFromNavEntries,
  type NavItemRow,
} from '@/lib/nav-items';
import { isNavGroup, publicEventNav } from '@/lib/public-event-nav';

function row(overrides: Partial<NavItemRow> & { id: string }): NavItemRow {
  return {
    label: overrides.label ?? overrides.id,
    href: overrides.href ?? `/${overrides.id}`,
    visible: overrides.visible ?? true,
    external: overrides.external ?? false,
    order: overrides.order ?? 0,
    parentId: overrides.parentId ?? null,
    ...overrides,
  };
}

describe('buildNavTree', () => {
  it('returns flat NavLink entries for rows with no children', () => {
    const rows: NavItemRow[] = [
      row({ id: 'a', order: 1 }),
      row({ id: 'b', order: 0 }),
    ];
    const tree = buildNavTree(rows);
    expect(tree).toEqual([
      { href: '/b', label: 'b' },
      { href: '/a', label: 'a' },
    ]);
  });

  it('sorts siblings by order ascending', () => {
    const rows: NavItemRow[] = [
      row({ id: 'third', order: 2 }),
      row({ id: 'first', order: 0 }),
      row({ id: 'second', order: 1 }),
    ];
    const tree = buildNavTree(rows).map((e) => (isNavGroup(e) ? e.label : e.href));
    expect(tree).toEqual(['/first', '/second', '/third']);
  });

  it('drops invisible top-level rows entirely', () => {
    const rows: NavItemRow[] = [
      row({ id: 'a', visible: false }),
      row({ id: 'b', visible: true }),
    ];
    expect(buildNavTree(rows)).toEqual([{ href: '/b', label: 'b' }]);
  });

  it('groups a top-level row with children into a NavGroup, ignoring its own href', () => {
    const rows: NavItemRow[] = [
      row({ id: 'parent', label: 'About', href: '#', order: 0 }),
      row({ id: 'child1', label: 'Venue', href: '/venue', order: 0, parentId: 'parent' }),
      row({ id: 'child2', label: 'FAQ', href: '/faq', order: 1, parentId: 'parent' }),
    ];
    const tree = buildNavTree(rows);
    expect(tree).toEqual([
      {
        label: 'About',
        children: [
          { href: '/venue', label: 'Venue' },
          { href: '/faq', label: 'FAQ' },
        ],
      },
    ]);
  });

  it('drops hidden children but keeps a visible parent as a group of the rest', () => {
    const rows: NavItemRow[] = [
      row({ id: 'parent', href: '#', order: 0 }),
      row({ id: 'child1', label: 'One', href: '/one', order: 0, parentId: 'parent', visible: true }),
      row({ id: 'child2', label: 'Two', href: '/two', order: 1, parentId: 'parent', visible: false }),
    ];
    const tree = buildNavTree(rows);
    expect(isNavGroup(tree[0]!)).toBe(true);
    if (isNavGroup(tree[0]!)) {
      expect(tree[0].children).toEqual([{ href: '/one', label: 'One' }]);
    }
  });

  it('drops an entire group (parent and children) when the parent itself is hidden', () => {
    const rows: NavItemRow[] = [
      row({ id: 'parent', href: '#', visible: false }),
      row({ id: 'child', href: '/x', parentId: 'parent', visible: true }),
    ];
    expect(buildNavTree(rows)).toEqual([]);
  });

  it('drops a childless group instead of rendering its # placeholder as a link', () => {
    expect(buildNavTree([row({ id: 'empty-group', href: '#' })])).toEqual([]);
  });

  it('drops a group when all of its children are hidden', () => {
    const rows: NavItemRow[] = [
      row({ id: 'parent', href: '#' }),
      row({ id: 'hidden-child', parentId: 'parent', visible: false }),
    ];
    expect(buildNavTree(rows)).toEqual([]);
  });

  it('marks external links', () => {
    const rows: NavItemRow[] = [row({ id: 'a', href: 'https://x.com', external: true })];
    expect(buildNavTree(rows)).toEqual([{ href: 'https://x.com', label: 'a', external: true }]);
  });

  it('ignores a grandchild row (depth cap is enforced by construction, not recursion)', () => {
    const rows: NavItemRow[] = [
      row({ id: 'grandparent', href: '#' }),
      row({ id: 'parent', href: '#', parentId: 'grandparent' }),
      row({ id: 'grandchild', href: '/deep', parentId: 'parent' }),
    ];
    const tree = buildNavTree(rows);
    // "parent" is a corrupt nested group placeholder, not a public link.
    // "grandchild" has parentId "parent", which is not a TOP-level row, so
    // it is never visited by the childrenByParent lookup keyed off tops.
    expect(tree).toEqual([]);
  });
});

describe('flattenToLinks', () => {
  it('passes flat links through unchanged', () => {
    const links = flattenToLinks([{ href: '/a', label: 'A' }]);
    expect(links).toEqual([{ href: '/a', label: 'A' }]);
  });

  it('unwraps a group into its children, dropping the group label', () => {
    const links = flattenToLinks([
      { href: '/a', label: 'A' },
      { label: 'Group', children: [{ href: '/b', label: 'B' }, { href: '/c', label: 'C' }] },
    ]);
    expect(links).toEqual([
      { href: '/a', label: 'A' },
      { href: '/b', label: 'B' },
      { href: '/c', label: 'C' },
    ]);
  });

  it('returns an empty array for an empty tree', () => {
    expect(flattenToLinks([])).toEqual([]);
  });
});

describe('hasRenderedNavHref', () => {
  it('finds reachable top-level and grouped links', () => {
    const rows: NavItemRow[] = [
      row({ id: 'news', href: '/news' }),
      row({ id: 'group', href: '#', order: 1 }),
      row({ id: 'register', href: '/events/demo/register', parentId: 'group' }),
    ];
    expect(hasRenderedNavHref(rows, '/news')).toBe(true);
    expect(hasRenderedNavHref(rows, '/events/demo/register')).toBe(true);
  });

  it('does not count a visible row hidden behind an invisible parent', () => {
    const rows: NavItemRow[] = [
      row({ id: 'group', href: '#', visible: false }),
      row({ id: 'register', href: '/events/demo/register', parentId: 'group' }),
    ];
    expect(hasRenderedNavHref(rows, '/events/demo/register')).toBe(false);
  });
});

describe('seedRowsFromNavEntries (#1223)', () => {
  it('seeded-defaults-shown-when-zero-rows: mirrors publicEventNav labels and hrefs', () => {
    const entries = publicEventNav('all-things-ai-2027', {
      showRegister: true,
      cfpOpen: false,
    });
    const rows = seedRowsFromNavEntries(entries);

    expect(rowsAreSeededDefaults(rows)).toBe(true);
    expect(rows.every((r) => isSeededNavItemId(r.id))).toBe(true);

    // Round-trip: editor rows rebuild the same public tree shape.
    expect(buildNavTree(rows)).toEqual(
      entries.map((entry) => {
        if (isNavGroup(entry)) {
          return {
            label: entry.label,
            children: entry.children.map((child) => {
              const link: { href: string; label: string; external?: boolean } = {
                href: child.href,
                label: child.label,
              };
              if (child.external) link.external = true;
              return link;
            }),
          };
        }
        const link: { href: string; label: string; external?: boolean } = {
          href: entry.href,
          label: entry.label,
        };
        if (entry.external) link.external = true;
        return link;
      })
    );

    const labels = rows.map((r) => r.label);
    expect(labels).toContain('Participate');
    expect(labels).toContain('Schedule');
    expect(labels).toContain('Speakers');
    expect(labels).toContain('Sponsors');
    expect(labels).toContain('Partners');
    expect(labels).toContain('Event Info');
    expect(labels).toContain('Register');
  });

  it('honours showRegister / externalTicketUrl / cfpOpen the same way publicEventNav does', () => {
    const withExternal = seedRowsFromNavEntries(
      publicEventNav('demo', {
        externalTicketUrl: 'https://tickets.example.com/buy',
        showRegister: true,
        cfpOpen: true,
      })
    );
    expect(withExternal.some((r) => r.href === 'https://tickets.example.com/buy')).toBe(
      true
    );
    expect(withExternal.some((r) => r.label === 'Submit a Talk')).toBe(true);

    const closed = seedRowsFromNavEntries(
      publicEventNav('demo', { showRegister: false, cfpOpen: false })
    );
    expect(closed.some((r) => r.label === 'Register')).toBe(false);
    expect(closed.some((r) => r.label === 'Submit a Talk')).toBe(false);
  });

  it('rowsAreSeededDefaults is false for real or mixed ids', () => {
    expect(rowsAreSeededDefaults([])).toBe(false);
    expect(
      rowsAreSeededDefaults([row({ id: 'clxyz', label: 'Saved' })])
    ).toBe(false);
    expect(
      rowsAreSeededDefaults([
        row({ id: 'seed:top:0', label: 'A' }),
        row({ id: 'clxyz', label: 'B' }),
      ])
    ).toBe(false);
  });
});

describe('default event footer (#1232)', () => {
  it('flat fallback matches the historic EventPublicFooter standard links', () => {
    expect(defaultEventFooterFlatLinks('demo')).toEqual([
      { href: '/events/demo', label: 'Overview' },
      { href: '/events/demo/schedule', label: 'Schedule' },
      { href: '/events/demo/speakers', label: 'Speakers' },
      { href: '/events/demo/sponsors', label: 'Sponsors' },
      { href: '/events/demo/policies', label: 'Policies' },
    ]);
  });

  it('column defaults seed into Conference / Community / Connect groups', () => {
    const columns = defaultEventFooterNav('demo');
    expect(columns.map((c) => c.label)).toEqual([
      'Conference',
      'Community',
      'Connect',
    ]);
    const seeded = seedRowsFromNavEntries(columns);
    expect(rowsAreSeededDefaults(seeded)).toBe(true);
    expect(seeded.every((r) => isSeededNavItemId(r.id))).toBe(true);
    // Round-trip through buildNavTree restores the column tree.
    const tree = buildNavTree(seeded);
    expect(tree).toEqual(columns);
  });
});

describe('All Things AI site footer seed (#2282)', () => {
  it('seeds the editor from the built-in columns and round-trips them', () => {
    const columns = ataiFooterColumnsAsNavGroups();
    expect(columns.map((column) => column.label)).toEqual([
      'Conference',
      'Community',
      'Connect',
    ]);
    const contact = columns
      .flatMap((column) => column.children)
      .find((link) => link.label === 'Contact Us');
    expect(contact?.href).toBe('https://allthingsai.org/contact');
    expect(contact?.external).toBeUndefined();
    const linkedin = columns
      .flatMap((column) => column.children)
      .find((link) => link.label === 'LinkedIn');
    expect(linkedin?.external).toBe(true);
    const meetups = columns
      .flatMap((column) => column.children)
      .find((link) => link.label === 'Meetups');
    expect(meetups?.external).toBeUndefined();
    expect(meetups?.href).toBe('https://allthingsai.org/meetups');

    const seeded = seedRowsFromNavEntries(columns);
    expect(rowsAreSeededDefaults(seeded)).toBe(true);
    expect(buildNavTree(seeded)).toEqual(columns);
  });

  it('the site navigation page seeds SITE footer columns from that list', () => {
    const page = readFileSync(
      join(process.cwd(), 'src/app/(admin)/organizer/admin/navigation/page.tsx'),
      'utf8'
    );
    expect(page).toContain("listNavItemRows({ scope: 'SITE', placement: 'FOOTER' })");
    expect(page).toContain('seedRowsFromNavEntries(ataiFooterColumnsAsNavGroups())');
    expect(page).toContain('scope="SITE"');
    expect(page).toContain('Site footer columns');
    expect(page).toContain('placement="FOOTER_LEGAL"');
  });
});
