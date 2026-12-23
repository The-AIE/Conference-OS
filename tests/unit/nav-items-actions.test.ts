/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #832 — navigation editor mutations. Round 2 (post cross-vendor review on
 * PR #990, both rounds): create is the only path that touches
 * scope/placement/eventId/parentId at all now — update is deliberately
 * narrowed to label/href/external/visible, re-deriving the row's real
 * scope (and, for EVENT rows, the real event slug via a DB lookup) rather
 * than trusting the caller for anything section-shaped. Both mutation
 * paths run inside a `$transaction` callback; the test mock below hands
 * that callback a shared `txClient` built from the same mocked model
 * methods `prisma.*` uses, exactly mirroring how real Prisma's
 * interactive transactions work.
 */

import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  navItemFindUnique: vi.fn(),
  navItemFindFirst: vi.fn(),
  navItemFindMany: vi.fn(),
  navItemCount: vi.fn(),
  navItemCreate: vi.fn(),
  navItemUpdate: vi.fn(),
  navItemDelete: vi.fn(),
  eventFindUnique: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
  // site-footer-write.ts (imported by the actions) also imports revalidateTag.
  revalidateTag: vi.fn(),
}));

const txClient = {
  navItem: {
    findUnique: mocks.navItemFindUnique,
    findFirst: mocks.navItemFindFirst,
    findMany: mocks.navItemFindMany,
    count: mocks.navItemCount,
    create: mocks.navItemCreate,
    update: mocks.navItemUpdate,
    delete: mocks.navItemDelete,
  },
  event: {
    findUnique: mocks.eventFindUnique,
  },
};

vi.mock('@/lib/db', () => ({
  prisma: {
    navItem: {
      findUnique: mocks.navItemFindUnique,
      findFirst: mocks.navItemFindFirst,
      findMany: mocks.navItemFindMany,
      count: mocks.navItemCount,
      create: mocks.navItemCreate,
      update: mocks.navItemUpdate,
      delete: mocks.navItemDelete,
    },
    event: {
      findUnique: mocks.eventFindUnique,
    },
    $transaction: mocks.transaction,
  },
}));

import {
  deleteNavItem,
  materializeEventFooterNav,
  materializeEventHeaderNav,
  materializeSiteFooterNav,
  moveNavItem,
  reorderNavSiblings,
  upsertNavItem,
} from '@/lib/nav-items-actions';
import {
  defaultEventFooterNav,
  seedRowsFromNavEntries,
  type NavItemRow,
} from '@/lib/nav-items';
import { publicEventNav } from '@/lib/public-event-nav';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('user_1');
  mocks.navItemFindFirst.mockResolvedValue(null); // "no siblings yet" default
  mocks.navItemCount.mockResolvedValue(0);
  // `$transaction` is used with the interactive-callback form everywhere in
  // the module under test — invoke the callback with a tx client and
  // return its result, exactly like real Prisma.
  mocks.transaction.mockImplementation(
    (arg: unknown, ..._rest: unknown[]) => {
      if (typeof arg === 'function') {
        return (arg as (tx: typeof txClient) => unknown)(txClient);
      }
      return Promise.resolve(arg);
    }
  );
});

describe('upsertNavItem — create: validation', () => {
  it('rejects an empty label', async () => {
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      label: '   ',
      href: '/about',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });

  it('rejects a label over 60 characters', async () => {
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      label: 'x'.repeat(61),
      href: '/about',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects a href that does not resolve to a known route', async () => {
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      label: 'Broken',
      href: '/nope-not-a-route',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });

  it('rejects an EVENT-scope item missing eventId', async () => {
    const result = await upsertNavItem({
      scope: 'EVENT',
      placement: 'HEADER',
      label: 'Register',
      href: '/events/my-event/register',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/event context/i);
  });

  it('derives an EVENT href context and revalidation target from eventId', async () => {
    mocks.eventFindUnique.mockResolvedValue({ slug: 'real-event' });
    const result = await upsertNavItem({
      scope: 'EVENT',
      placement: 'HEADER',
      eventId: 'evt_real',
      label: 'Register',
      href: '/events/real-event/register',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(true);
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { id: 'evt_real' },
      select: { slug: true },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/real-event');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/real-event/navigation'
    );
  });

  it('rejects an EVENT-scope item when eventId does not resolve', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await upsertNavItem({
      scope: 'EVENT',
      placement: 'HEADER',
      eventId: 'evt_missing',
      label: 'Register',
      href: '/events/fake/register',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/event not found/i);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });

  it('always accepts the "#" group placeholder', async () => {
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      label: 'About',
      href: '#',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(true);
    expect(mocks.navItemCreate).toHaveBeenCalled();
  });

  it('requires admin before touching the database', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('unauthorized'));
    await expect(
      upsertNavItem({
        scope: 'SITE',
        placement: 'HEADER',
        label: 'About',
        href: '/about',
        external: false,
        visible: true,
      })
    ).rejects.toThrow('unauthorized');
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });
});

describe('upsertNavItem — create: depth cap (#832 guardrail: one group level)', () => {
  it('rejects nesting under a row that already has a parent', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      parentId: 'grandparent',
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      href: '#',
    });
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      parentId: 'some-parent',
      label: 'Deep',
      href: '/about',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/one level deep/i);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });

  it('rejects a parent from a different section (cross-scope nesting)', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      parentId: null,
      scope: 'EVENT',
      placement: 'HEADER',
      eventId: 'evt_1',
      href: '#',
    });
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      parentId: 'cross-section-parent',
      label: 'Deep',
      href: '/about',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects nesting under an ordinary link (server-enforced, not just the UI filter)', async () => {
    // #832 PR #990 round 2 finding: the editor UI only offers a real group
    // (href === '#') as a nesting target, but the server itself didn't
    // check that — a direct action call could still convert a plain link
    // into a dead-link group.
    mocks.navItemFindUnique.mockResolvedValue({
      parentId: null,
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      href: '/news', // a real link, not a group placeholder
    });
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      parentId: 'ordinary-link',
      label: 'Deep',
      href: '/about',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/only a group/i);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });

  it('accepts nesting under a valid top-level group placeholder', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      parentId: null,
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      href: '#',
    });
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      parentId: 'valid-parent',
      label: 'Venue',
      href: '/about',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(true);
    expect(mocks.navItemCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ parentId: 'valid-parent' }),
      })
    );
  });

  it('rejects creating a nested group placeholder', async () => {
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      parentId: 'parent-group',
      label: 'Nested group',
      href: '#',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/top-level/i);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });

  it('allows a group to receive any number of children (no cap from a stale filter)', async () => {
    // #832 PR #990 round 1 finding: an earlier version of the CLIENT filter
    // accidentally excluded any group that already had one child, capping
    // every group at exactly one. The server itself never had a cap —
    // this test pins that a group with existing children is still a valid
    // nesting target.
    mocks.navItemFindUnique.mockResolvedValue({
      parentId: null,
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      href: '#',
    });
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      parentId: 'group-with-a-child-already',
      label: 'Second child',
      href: '/news',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(true);
  });
});

describe('upsertNavItem — create: order assignment', () => {
  it('creates a new row with order = max(sibling order) + 1, not a raw count', async () => {
    // #832 PR #990 round 1 finding: COUNT collides with a gap left by a
    // prior delete (e.g. [0, 2] after deleting the middle of [0, 1, 2] —
    // COUNT hands out 1, which already exists as a DIFFERENT row's order
    // in this scenario's sibling set). max(order) + 1 never collides.
    mocks.navItemFindFirst.mockResolvedValue({ order: 2 });
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      label: 'News',
      href: '/news',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(true);
    expect(mocks.navItemFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { order: 'desc' } })
    );
    expect(mocks.navItemCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ order: 3 }) })
    );
  });

  it('assigns order 0 for the first item in a section (no siblings yet)', async () => {
    mocks.navItemFindFirst.mockResolvedValue(null);
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      label: 'News',
      href: '/news',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(true);
    expect(mocks.navItemCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ order: 0 }) })
    );
  });
});

describe('upsertNavItem — update: narrowed to label/href/external/visible', () => {
  it('updates an existing SITE row, never touching scope/placement/eventId/parentId', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
    });
    const result = await upsertNavItem({
      id: 'existing-id',
      scope: 'SITE',
      placement: 'HEADER',
      label: 'News (renamed)',
      href: '/news',
      external: false,
      visible: false,
    });
    expect(result.ok).toBe(true);
    expect(mocks.navItemUpdate).toHaveBeenCalledWith({
      where: { id: 'existing-id' },
      data: {
        label: 'News (renamed)',
        href: '/news',
        external: false,
        visible: false,
      },
    });
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('validates an EVENT row\'s href against its REAL section, re-deriving the slug from the database', async () => {
    // #832 PR #990 round 1+2 findings, now fully closed: an update used to
    // validate against (and could reassign) the CALLER's claimed scope.
    // Now it re-reads the row's real scope, and for an EVENT row, its real
    // slug via a DB lookup (NavItem stores eventId, not a slug) — a
    // SITE-shaped href on a real EVENT row is correctly rejected even if
    // the caller claims scope: 'SITE'.
    mocks.navItemFindUnique.mockResolvedValue({
      scope: 'EVENT',
      placement: 'HEADER',
      eventId: 'evt_real',
    });
    mocks.eventFindUnique.mockResolvedValue({ slug: 'my-event' });
    const result = await upsertNavItem({
      id: 'existing-id',
      scope: 'SITE', // deliberately wrong claim — must not matter
      placement: 'HEADER',
      label: 'Renamed',
      href: '/about', // valid for SITE, NOT valid for EVENT
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'evt_real' } })
    );
    expect(mocks.navItemUpdate).not.toHaveBeenCalled();
  });

  it('accepts a real EVENT-shaped href once the row\'s real scope + slug are used', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      scope: 'EVENT',
      placement: 'HEADER',
      eventId: 'evt_real',
    });
    mocks.eventFindUnique.mockResolvedValue({ slug: 'my-event' });
    const result = await upsertNavItem({
      id: 'existing-id',
      scope: 'SITE', // still wrong — still must not matter
      placement: 'HEADER',
      label: 'Register',
      href: '/events/my-event/register',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(true);
    expect(mocks.navItemUpdate).toHaveBeenCalledWith({
      where: { id: 'existing-id' },
      data: {
        label: 'Register',
        href: '/events/my-event/register',
        external: false,
        visible: true,
      },
    });
  });

  it('fails when the row being updated does not exist', async () => {
    mocks.navItemFindUnique.mockResolvedValue(null);
    const result = await upsertNavItem({
      id: 'missing',
      scope: 'SITE',
      placement: 'HEADER',
      label: 'Ghost',
      href: '/about',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not found/i);
    expect(mocks.navItemUpdate).not.toHaveBeenCalled();
  });

  it('ignores a caller-supplied parentId entirely on update', async () => {
    // #832 PR #990 round 2 finding: reparenting via update could leave a
    // duplicate sibling `order` (the update never recalculated it). Update
    // now never reads or writes parentId at all — pinned here by supplying
    // one and confirming it's absent from both any read-check and the
    // final write.
    mocks.navItemFindUnique.mockResolvedValue({
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
    });
    const result = await upsertNavItem({
      id: 'existing-id',
      scope: 'SITE',
      placement: 'HEADER',
      parentId: 'attempted-new-parent',
      label: 'News',
      href: '/news',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(true);
    // Only ONE findUnique call — the existing-row lookup. No second call
    // to resolve 'attempted-new-parent' as a candidate group.
    expect(mocks.navItemFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.navItemUpdate).toHaveBeenCalledWith({
      where: { id: 'existing-id' },
      data: { label: 'News', href: '/news', external: false, visible: true },
    });
  });

  it('rejects converting an ordinary link into a group placeholder', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      href: '/news',
    });
    const result = await upsertNavItem({
      id: 'existing-id',
      scope: 'SITE',
      placement: 'HEADER',
      label: 'News',
      href: '#',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/cannot be converted/i);
    expect(mocks.navItemUpdate).not.toHaveBeenCalled();
  });

  it('rejects converting a group placeholder into an ordinary link', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      href: '#',
    });
    const result = await upsertNavItem({
      id: 'existing-id',
      scope: 'SITE',
      placement: 'HEADER',
      label: 'Group',
      href: '/news',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/cannot be converted/i);
    expect(mocks.navItemUpdate).not.toHaveBeenCalled();
  });
});

describe('upsertNavItem — serialization conflict', () => {
  it('surfaces a friendly retry message on a Prisma P2034 conflict', async () => {
    mocks.transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: 'test' })
    );
    const result = await upsertNavItem({
      scope: 'SITE',
      placement: 'HEADER',
      label: 'News',
      href: '/news',
      external: false,
      visible: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/retry/i);
  });

  it('re-throws a non-serialization error rather than swallowing it', async () => {
    mocks.transaction.mockRejectedValueOnce(new Error('boom'));
    await expect(
      upsertNavItem({
        scope: 'SITE',
        placement: 'HEADER',
        label: 'News',
        href: '/news',
        external: false,
        visible: true,
      })
    ).rejects.toThrow('boom');
  });
});

describe('materializeEventHeaderNav (#1223)', () => {
  function seededItems(slug = 'demo') {
    const rows = seedRowsFromNavEntries(
      publicEventNav(slug, { showRegister: true, cfpOpen: false })
    );
    return rows.map((row: NavItemRow) => ({
      tempId: row.id,
      parentTempId: row.parentId,
      label: row.label,
      href: row.href,
      external: row.external,
      visible: row.visible,
      order: row.order,
    }));
  }

  it('first-save-persists-all-visible-items-not-just-the-edited-one', async () => {
    const items = seededItems('demo');
    // Simulate organizer editing only Schedule's label before first save.
    const schedule = items.find((i) => i.label === 'Schedule');
    expect(schedule).toBeDefined();
    schedule!.label = 'Agenda';

    mocks.eventFindUnique.mockResolvedValue({ slug: 'demo' });
    mocks.navItemCount.mockResolvedValue(0);

    let createSeq = 0;
    const createdIds: string[] = [];
    mocks.navItemCreate.mockImplementation(
      async (_args: { data: { label: string; href: string; parentId: string | null } }) => {
        createSeq += 1;
        const id = `real-${createSeq}`;
        createdIds.push(id);
        return { id };
      }
    );
    // Parent-group validation is now a pure in-memory check (#1237) — no
    // tx.navItem.findUnique round-trip during materialize, so no mock needed.

    const result = await materializeEventHeaderNav({
      eventId: 'evt_1',
      items,
    });

    expect(result.ok).toBe(true);
    // Every seeded item (tops + children) must be created — not only Agenda.
    expect(mocks.navItemCreate).toHaveBeenCalledTimes(items.length);
    const createdLabels = mocks.navItemCreate.mock.calls.map(
      (call: unknown[]) =>
        (call[0] as { data: { label: string } }).data.label
    );
    expect(createdLabels).toContain('Agenda');
    expect(createdLabels).toContain('Participate');
    expect(createdLabels).toContain('Speakers');
    expect(createdLabels).toContain('Register');
    expect(createdLabels).toContain('Event Info');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/demo');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/demo/navigation'
    );
  });

  it('refuses when EVENT HEADER rows already exist', async () => {
    mocks.eventFindUnique.mockResolvedValue({ slug: 'demo' });
    mocks.navItemCount.mockResolvedValue(3);

    const result = await materializeEventHeaderNav({
      eventId: 'evt_1',
      items: seededItems(),
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already saved/i);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });

  it('rejects an empty item list', async () => {
    const result = await materializeEventHeaderNav({
      eventId: 'evt_1',
      items: [],
    });
    expect(result.ok).toBe(false);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('#1237: creates nothing when a later item fails validation (no partial commit)', async () => {
    // A Prisma interactive transaction only rolls back on throw — returning
    // { ok: false } after some tx.navItem.create() calls already ran would
    // leave those rows permanently committed. This proves validation runs
    // to completion over every item before any create is issued.
    const items = seededItems('demo');
    const last = items[items.length - 1]!;
    last.label = 'x'.repeat(500); // exceeds MAX_LABEL_LENGTH

    mocks.eventFindUnique.mockResolvedValue({ slug: 'demo' });
    mocks.navItemCount.mockResolvedValue(0);

    const result = await materializeEventHeaderNav({
      eventId: 'evt_1',
      items,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/characters or fewer/i);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });
});

describe('deleteNavItem', () => {
  it('deletes by id and revalidates', async () => {
    mocks.navItemFindUnique.mockResolvedValue({ scope: 'SITE', eventId: null });
    mocks.navItemDelete.mockResolvedValue(undefined);
    const result = await deleteNavItem('row-1');
    expect(result.ok).toBe(true);
    expect(mocks.navItemDelete).toHaveBeenCalledWith({ where: { id: 'row-1' } });
    expect(mocks.revalidatePath).toHaveBeenCalled();
  });

  it('reports a missing row instead of claiming a successful delete', async () => {
    mocks.navItemFindUnique.mockResolvedValue(null);
    const result = await deleteNavItem('missing');
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not found/i);
    expect(mocks.navItemDelete).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('maps a delete race reported as Prisma P2025 to not found', async () => {
    mocks.navItemFindUnique.mockResolvedValue({ scope: 'SITE', eventId: null });
    mocks.navItemDelete.mockRejectedValueOnce(
      Object.assign(new Error('gone'), { code: 'P2025' })
    );
    const result = await deleteNavItem('missing');
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not found/i);
  });

  it('rethrows an unexpected delete failure', async () => {
    mocks.navItemFindUnique.mockResolvedValue({ scope: 'SITE', eventId: null });
    mocks.navItemDelete.mockRejectedValueOnce(new Error('database offline'));
    await expect(deleteNavItem('row-1')).rejects.toThrow('database offline');
  });

  it('revalidates an EVENT delete using the database slug', async () => {
    mocks.navItemFindUnique.mockResolvedValue({ scope: 'EVENT', eventId: 'evt_real' });
    mocks.eventFindUnique.mockResolvedValue({ slug: 'real-event' });
    mocks.navItemDelete.mockResolvedValue(undefined);
    const result = await deleteNavItem('row-1');
    expect(result.ok).toBe(true);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/real-event');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/real-event/navigation'
    );
  });
});

describe('moveNavItem', () => {
  const siblings = [
    { id: 'a', order: 0 },
    { id: 'b', order: 1 },
    { id: 'c', order: 2 },
  ];

  beforeEach(() => {
    mocks.navItemFindUnique.mockResolvedValue({
      id: 'b',
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      parentId: null,
    });
    mocks.navItemFindMany.mockResolvedValue(siblings);
  });

  it('swaps order with the previous sibling on "up"', async () => {
    const result = await moveNavItem('b', 'up');
    expect(result.ok).toBe(true);
    expect(mocks.navItemUpdate).toHaveBeenNthCalledWith(1, { where: { id: 'b' }, data: { order: 0 } });
    expect(mocks.navItemUpdate).toHaveBeenNthCalledWith(2, { where: { id: 'a' }, data: { order: 1 } });
  });

  it('swaps order with the next sibling on "down"', async () => {
    const result = await moveNavItem('b', 'down');
    expect(result.ok).toBe(true);
    expect(mocks.navItemUpdate).toHaveBeenNthCalledWith(1, { where: { id: 'b' }, data: { order: 2 } });
    expect(mocks.navItemUpdate).toHaveBeenNthCalledWith(2, { where: { id: 'c' }, data: { order: 1 } });
  });

  it('refuses to move the first item further up', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      id: 'a',
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      parentId: null,
    });
    const result = await moveNavItem('a', 'up');
    expect(result.ok).toBe(false);
    expect(mocks.navItemUpdate).not.toHaveBeenCalled();
  });

  it('refuses to move the last item further down', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      id: 'c',
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      parentId: null,
    });
    const result = await moveNavItem('c', 'down');
    expect(result.ok).toBe(false);
    expect(mocks.navItemUpdate).not.toHaveBeenCalled();
  });

  it('errors when the item is not found', async () => {
    mocks.navItemFindUnique.mockResolvedValue(null);
    const result = await moveNavItem('missing', 'up');
    expect(result.ok).toBe(false);
  });

  it('surfaces a friendly retry message on a serialization conflict (Prisma P2034)', async () => {
    mocks.transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: 'test' })
    );
    const result = await moveNavItem('b', 'up');
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/retry/i);
  });

  it('revalidates an EVENT move using the database slug', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      id: 'b',
      scope: 'EVENT',
      placement: 'HEADER',
      eventId: 'evt_real',
      parentId: null,
    });
    mocks.eventFindUnique.mockResolvedValue({ slug: 'real-event' });
    const result = await moveNavItem('b', 'up');
    expect(result.ok).toBe(true);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/real-event');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/real-event/navigation'
    );
  });
});

describe('materializeEventFooterNav (#1232)', () => {
  function seededItems(slug = 'demo') {
    const rows = seedRowsFromNavEntries(defaultEventFooterNav(slug));
    return rows.map((row: NavItemRow) => ({
      tempId: row.id,
      parentTempId: row.parentId,
      label: row.label,
      href: row.href,
      external: row.external,
      visible: row.visible,
      order: row.order,
    }));
  }

  it('first-save-persists-all-visible-items-not-just-the-edited-one', async () => {
    const items = seededItems('demo');
    // Simulate organizer editing only Schedule's label before first save.
    const schedule = items.find((i) => i.label === 'Schedule');
    expect(schedule).toBeDefined();
    schedule!.label = 'Agenda';

    mocks.eventFindUnique.mockResolvedValue({ slug: 'demo' });
    mocks.navItemCount.mockResolvedValue(0);

    let createSeq = 0;
    mocks.navItemCreate.mockImplementation(
      async (_args: { data: { label: string; href: string; parentId: string | null } }) => {
        createSeq += 1;
        const id = `real-${createSeq}`;
        return { id };
      }
    );
    // Parent-group validation is now a pure in-memory check (#1237) — no
    // tx.navItem.findUnique round-trip during materialize, so no mock needed.

    const result = await materializeEventFooterNav({
      eventId: 'evt_1',
      items,
    });

    expect(result.ok).toBe(true);
    // Every seeded item (columns + links) must be created — not only Agenda.
    expect(mocks.navItemCreate).toHaveBeenCalledTimes(items.length);
    const createdLabels = mocks.navItemCreate.mock.calls.map(
      (call: unknown[]) =>
        (call[0] as { data: { label: string } }).data.label
    );
    expect(createdLabels).toContain('Agenda');
    expect(createdLabels).toContain('Conference');
    expect(createdLabels).toContain('Community');
    expect(createdLabels).toContain('Connect');
    expect(createdLabels).toContain('Speakers');
    expect(createdLabels).toContain('Policies');

    // All creates target EVENT FOOTER placement.
    for (const call of mocks.navItemCreate.mock.calls) {
      const data = (call[0] as { data: { placement: string; scope: string } }).data;
      expect(data.scope).toBe('EVENT');
      expect(data.placement).toBe('FOOTER');
    }

    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/demo');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/demo/navigation'
    );
  });

  it('refuses when EVENT FOOTER rows already exist (race guard)', async () => {
    mocks.eventFindUnique.mockResolvedValue({ slug: 'demo' });
    mocks.navItemCount.mockResolvedValue(3);

    const result = await materializeEventFooterNav({
      eventId: 'evt_1',
      items: seededItems(),
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already saved/i);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });

  it('rejects an empty item list', async () => {
    const result = await materializeEventFooterNav({
      eventId: 'evt_1',
      items: [],
    });
    expect(result.ok).toBe(false);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('#1237: creates nothing when a later item fails validation (no partial commit)', async () => {
    // A Prisma interactive transaction only rolls back on throw — returning
    // { ok: false } after some tx.navItem.create() calls already ran would
    // leave those rows permanently committed. This proves validation runs
    // to completion over every item before any create is issued.
    const items = seededItems('demo');
    const last = items[items.length - 1]!;
    last.label = 'x'.repeat(500); // exceeds MAX_LABEL_LENGTH

    mocks.eventFindUnique.mockResolvedValue({ slug: 'demo' });
    mocks.navItemCount.mockResolvedValue(0);

    const result = await materializeEventFooterNav({
      eventId: 'evt_1',
      items,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/characters or fewer/i);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });
});

describe('reorderNavSiblings (#1232)', () => {
  it('rewrites order to 0..n-1 for the full sibling set', async () => {
    mocks.navItemFindMany
      .mockResolvedValueOnce([
        {
          id: 'a',
          scope: 'EVENT',
          placement: 'FOOTER',
          eventId: 'evt_1',
          parentId: null,
        },
        {
          id: 'b',
          scope: 'EVENT',
          placement: 'FOOTER',
          eventId: 'evt_1',
          parentId: null,
        },
        {
          id: 'c',
          scope: 'EVENT',
          placement: 'FOOTER',
          eventId: 'evt_1',
          parentId: null,
        },
      ])
      .mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
    mocks.eventFindUnique.mockResolvedValue({ slug: 'demo' });

    const result = await reorderNavSiblings(['c', 'a', 'b']);
    expect(result.ok).toBe(true);
    expect(mocks.navItemUpdate).toHaveBeenNthCalledWith(1, {
      where: { id: 'c' },
      data: { order: 0 },
    });
    expect(mocks.navItemUpdate).toHaveBeenNthCalledWith(2, {
      where: { id: 'a' },
      data: { order: 1 },
    });
    expect(mocks.navItemUpdate).toHaveBeenNthCalledWith(3, {
      where: { id: 'b' },
      data: { order: 2 },
    });
  });

  it('rejects a partial sibling list', async () => {
    mocks.navItemFindMany
      .mockResolvedValueOnce([
        {
          id: 'a',
          scope: 'EVENT',
          placement: 'FOOTER',
          eventId: 'evt_1',
          parentId: null,
        },
        {
          id: 'b',
          scope: 'EVENT',
          placement: 'FOOTER',
          eventId: 'evt_1',
          parentId: null,
        },
      ])
      .mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);

    const result = await reorderNavSiblings(['b', 'a']);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/every sibling/i);
    expect(mocks.navItemUpdate).not.toHaveBeenCalled();
  });
});

describe('upsertNavItem — PARENT_BAR placement (#1983)', () => {
  it('rejects PARENT_BAR for EVENT scope before any write', async () => {
    mocks.eventFindUnique.mockResolvedValue({ slug: 'ai-space-jam' });
    const result = await upsertNavItem({
      scope: 'EVENT',
      placement: 'PARENT_BAR',
      eventId: 'evt_1',
      label: 'Brand',
      href: 'https://brand.example.org',
      external: true,
      visible: true,
    });
    expect(result).toEqual({ ok: false, error: 'Parent site bar links are site-wide only.' });
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('accepts PARENT_BAR for SITE scope and keeps the https and same-section nesting rules', async () => {
    const ok = await upsertNavItem({
      scope: 'SITE',
      placement: 'PARENT_BAR',
      label: 'News',
      href: 'https://brand.example.org/newsletter',
      external: true,
      visible: true,
    });
    expect(ok).toEqual({ ok: true });
    expect(mocks.navItemCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ scope: 'SITE', placement: 'PARENT_BAR', eventId: null, parentId: null }),
    });

    mocks.navItemCreate.mockClear();
    const http = await upsertNavItem({
      scope: 'SITE',
      placement: 'PARENT_BAR',
      label: 'News',
      href: 'http://brand.example.org/newsletter',
      external: true,
      visible: true,
    });
    expect(http.ok).toBe(false);

    mocks.navItemFindUnique.mockResolvedValue({
      parentId: null,
      scope: 'SITE',
      placement: 'HEADER',
      eventId: null,
      href: '#',
    });
    const crossSection = await upsertNavItem({
      scope: 'SITE',
      placement: 'PARENT_BAR',
      parentId: 'grp_header',
      label: 'Speak',
      href: 'https://brand.example.org/speak',
      external: true,
      visible: true,
    });
    expect(crossSection).toEqual({ ok: false, error: 'A group and its links must be in the same section.' });
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });
});

describe('SITE FOOTER (#2282)', () => {
  it('accepts a SITE FOOTER column and a same-tab https child, and revalidates public layouts', async () => {
    const column = await upsertNavItem({
      scope: 'SITE',
      placement: 'FOOTER',
      label: 'Conference',
      href: '#',
      external: false,
      visible: true,
    });
    expect(column).toEqual({ ok: true });
    expect(mocks.navItemCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        scope: 'SITE',
        placement: 'FOOTER',
        eventId: null,
        parentId: null,
        href: '#',
      }),
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/', 'layout');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/[eventSlug]', 'layout');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/organizer/admin/navigation');

    mocks.navItemFindUnique.mockResolvedValue({
      parentId: null,
      scope: 'SITE',
      placement: 'FOOTER',
      eventId: null,
      href: '#',
    });
    const child = await upsertNavItem({
      scope: 'SITE',
      placement: 'FOOTER',
      parentId: 'col',
      label: 'Meetups',
      href: 'https://example.org/meetups',
      external: false,
      visible: true,
    });
    expect(child).toEqual({ ok: true });

    const mailto = await upsertNavItem({
      scope: 'SITE',
      placement: 'FOOTER',
      parentId: 'col',
      label: 'Email',
      href: 'mailto:info@example.org',
      external: false,
      visible: true,
    });
    expect(mailto).toEqual({ ok: true });
  });

  it('still rejects a second nesting level on SITE FOOTER', async () => {
    mocks.navItemFindUnique.mockResolvedValue({
      parentId: 'col',
      scope: 'SITE',
      placement: 'FOOTER',
      eventId: null,
      href: '#',
    });
    const nested = await upsertNavItem({
      scope: 'SITE',
      placement: 'FOOTER',
      parentId: 'already-a-child',
      label: 'Too deep',
      href: '/about',
      external: false,
      visible: true,
    });
    expect(nested.ok).toBe(false);
    expect(nested.error).toMatch(/one level deep/i);
    expect(mocks.navItemCreate).not.toHaveBeenCalled();
  });

  it('materializeSiteFooterNav persists the full list as SITE FOOTER rows', async () => {
    mocks.navItemCount.mockResolvedValue(0);
    let createSeq = 0;
    mocks.navItemCreate.mockImplementation(async () => {
      createSeq += 1;
      return { id: `real-${createSeq}` };
    });

    const result = await materializeSiteFooterNav({
      items: [
        {
          tempId: 'seed:top:0',
          parentTempId: null,
          label: 'Connect',
          href: '#',
          external: false,
          visible: true,
          order: 0,
        },
        {
          tempId: 'seed:top:0:child:0',
          parentTempId: 'seed:top:0',
          label: 'Email',
          href: 'mailto:info@example.org',
          external: false,
          visible: true,
          order: 0,
        },
        {
          tempId: 'seed:top:0:child:1',
          parentTempId: 'seed:top:0',
          label: 'LinkedIn',
          href: 'https://www.linkedin.com/company/example-conf/',
          external: true,
          visible: true,
          order: 1,
        },
      ],
    });

    expect(result).toEqual({ ok: true });
    expect(mocks.navItemCreate).toHaveBeenCalledTimes(3);
    for (const call of mocks.navItemCreate.mock.calls) {
      const data = (call[0] as { data: { scope: string; placement: string; eventId: string | null } }).data;
      expect(data.scope).toBe('SITE');
      expect(data.placement).toBe('FOOTER');
      expect(data.eventId).toBeNull();
    }
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/', 'layout');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/[eventSlug]', 'layout');
  });

  it('rejects a nested group when materializing the site footer', async () => {
    const result = await materializeSiteFooterNav({
      items: [
        {
          tempId: 'col',
          parentTempId: null,
          label: 'Connect',
          href: '#',
          external: false,
          visible: true,
          order: 0,
        },
        {
          tempId: 'nested-group',
          parentTempId: 'col',
          label: 'More',
          href: '#',
          external: false,
          visible: true,
          order: 0,
        },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/top-level/i);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
