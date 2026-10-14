/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2283: get_site_footer / update_site_footer.
 * Auth is the handler's first step. A bad href never deletes rows.
 * Replace-all is one transaction, and the audit insert shares it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpAuthContext } from '@/lib/mcp-acl';

type Row = {
  id: string;
  scope: string;
  placement: string;
  eventId: string | null;
  parentId: string | null;
  label: string;
  href: string;
  external: boolean;
  visible: boolean;
  order: number;
};

type Org = { id: string; blurb: string | null; location: string | null };

const { store, mocks } = vi.hoisted(() => {
  const store = {
    rows: [] as Row[],
    org: null as Org | null,
    seq: 1,
    inTx: false,
    reads: 0,
  };
  return {
    store,
    mocks: {
      requireAdmin: vi.fn(),
      revalidatePath: vi.fn(),
      revalidateTag: vi.fn(),
      auditLogCreate: vi.fn(),
    },
  };
});

function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  if (where.scope !== undefined && row.scope !== where.scope) return false;
  if (where.placement !== undefined && row.placement !== where.placement) return false;
  if ('eventId' in where && row.eventId !== (where.eventId as string | null)) return false;
  if ('parentId' in where) {
    const parent = where.parentId as { not?: null } | string | null;
    if (parent === null) {
      if (row.parentId !== null) return false;
    } else if (parent && typeof parent === 'object' && 'not' in parent) {
      if (row.parentId === parent.not) return false;
    } else if (row.parentId !== parent) return false;
  }
  return true;
}

function client() {
  return {
    navItem: {
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        store.reads += 1;
        return store.rows.filter((row) => matches(row, where)).map((row) => ({ ...row }));
      }),
      deleteMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        const before = store.rows.length;
        store.rows = store.rows.filter((row) => !matches(row, where));
        return { count: before - store.rows.length };
      }),
      create: vi.fn(async ({ data }: { data: Omit<Row, 'id'> }) => {
        const row: Row = { id: `row-${store.seq++}`, ...data };
        store.rows.push(row);
        return { id: row.id };
      }),
      count: vi.fn(async () => store.rows.length),
    },
    organization: {
      findFirst: vi.fn(async () => {
        store.reads += 1;
        return store.org ? { ...store.org } : null;
      }),
      update: vi.fn(async ({ data }: { data: Partial<Org> }) => {
        if (!store.org) throw new Error('no org');
        store.org = { ...store.org, ...data };
        return store.org;
      }),
    },
    auditLog: {
      create: mocks.auditLogCreate,
    },
    $transaction: vi.fn(async (fn: (tx: ReturnType<typeof client>) => Promise<unknown>) => {
      const snap = {
        rows: store.rows.map((row) => ({ ...row })),
        org: store.org ? { ...store.org } : null,
      };
      store.inTx = true;
      try {
        return await fn(client());
      } catch (error) {
        store.rows = snap.rows;
        store.org = snap.org;
        throw error;
      } finally {
        store.inTx = false;
      }
    }),
  };
}

vi.mock('@/lib/db', () => ({ prisma: client() }));
vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
  revalidateTag: mocks.revalidateTag,
  updateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

import { authorizeToolCall } from '@/lib/mcp-acl';
import { BY_NAME } from '@/lib/mcp-tools/registry';
import { getSiteFooterTool, updateSiteFooterTool } from '@/lib/mcp-tools/site-footer';
import { replaceSiteFooterNav } from '@/lib/nav-items-actions';
import { ORG_ROOT_BRANDING_CACHE_TAG } from '@/lib/organization-root-branding';
import { siteFooterBrandingCacheTag } from '@/lib/site-footer-write';
import { ATAI_FOOTER_COLUMNS, ATAI_FOOTER_LEGAL_LINKS } from '@/lib/atai-site-chrome';

const cosAdmin: McpAuthContext = {
  keyId: 'key_cos',
  eventId: null,
  scopes: ['mcp'],
  role: 'cos_admin',
  principalType: 'API_KEY',
};

const eventScopedCos: McpAuthContext = {
  ...cosAdmin,
  keyId: 'key_cos_event',
  eventId: 'evt_1',
};

const systemEventAdmin: McpAuthContext = {
  keyId: 'key_event',
  eventId: null,
  scopes: ['mcp'],
  role: 'event_admin',
  principalType: 'API_KEY',
};

function column(label: string, links: Array<Record<string, unknown>>) {
  return { label, links };
}

const VALID_COLUMNS = [
  column('Conference', [
    { label: 'Meetups', href: 'https://allthingsai.org/meetups', external: false },
    { label: 'About', href: '/about', visible: false },
  ]),
  column('Connect', [
    { label: 'Email', href: 'mailto:info@allthingsai.org' },
    {
      label: 'LinkedIn',
      href: 'https://www.linkedin.com/company/all-things-ai-live/',
      external: true,
    },
  ]),
];

function seedSavedFooter() {
  store.rows = [
    {
      id: 'old-col',
      scope: 'SITE',
      placement: 'FOOTER',
      eventId: null,
      parentId: null,
      label: 'Old column',
      href: '#',
      external: false,
      visible: true,
      order: 0,
    },
    {
      id: 'old-link',
      scope: 'SITE',
      placement: 'FOOTER',
      eventId: null,
      parentId: 'old-col',
      label: 'Old link',
      href: '/about',
      external: false,
      visible: true,
      order: 0,
    },
    {
      id: 'old-legal',
      scope: 'SITE',
      placement: 'FOOTER_LEGAL',
      eventId: null,
      parentId: null,
      label: 'Old legal',
      href: '/privacy',
      external: false,
      visible: true,
      order: 0,
    },
  ];
  store.org = { id: 'org-1', blurb: 'Saved blurb', location: 'Durham' };
}

function footerRows() {
  return store.rows.filter((row) => row.placement === 'FOOTER');
}

beforeEach(() => {
  store.rows = [];
  store.org = { id: 'org-1', blurb: null, location: null };
  store.seq = 1;
  store.inTx = false;
  store.reads = 0;
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin-1');
  mocks.auditLogCreate.mockImplementation(async () => {
    if (!store.inTx) throw new Error('audit ran outside the transaction');
    return { id: 'audit-1' };
  });
});

describe('site footer MCP registry (#2283)', () => {
  it('registers both tools as system-tier and refuses event-scoped keys', () => {
    const read = BY_NAME.get('get_site_footer');
    const write = BY_NAME.get('update_site_footer');
    expect(read?.tier).toBe('system');
    expect(read?.write).toBe(false);
    expect(read?.noEventTarget).toBe(true);
    expect(write?.tier).toBe('system');
    expect(write?.write).toBe(true);
    expect(write?.noEventTarget).toBe(true);

    // System tier alone allows an event-scoped key. noEventTarget is what refuses it.
    const systemOnly = authorizeToolCall('system', eventScopedCos, null);
    expect(systemOnly.ok).toBe(true);
    const refused = authorizeToolCall('system', eventScopedCos, 'evt_1', {
      noEventTarget: true,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe(-32003);

    const roleRefused = authorizeToolCall('system', systemEventAdmin, null, {
      noEventTarget: true,
    });
    expect(roleRefused.ok).toBe(false);
  });

  it('uses the same branding cache tag as getCachedOrgRootBranding', () => {
    expect(siteFooterBrandingCacheTag()).toBe(ORG_ROOT_BRANDING_CACHE_TAG);
  });
});

describe('get_site_footer (#2283)', () => {
  it('rejects an event-scoped key before any read', async () => {
    seedSavedFooter();
    await expect(getSiteFooterTool({}, eventScopedCos, null)).rejects.toThrow(/event-scoped/);
    expect(store.reads).toBe(0);
    expect(store.rows.map((row) => row.id)).toEqual(['old-col', 'old-link', 'old-legal']);
  });

  it('rejects a system-wide event administrator before any read', async () => {
    seedSavedFooter();
    await expect(getSiteFooterTool({}, systemEventAdmin, null)).rejects.toThrow(
      /Conference OS Administrator/
    );
    expect(store.reads).toBe(0);
  });

  it('reports the built-in columns and legal links when nothing is saved', async () => {
    store.org = { id: 'org-1', blurb: null, location: null };
    const result = await getSiteFooterTool({}, cosAdmin, null);
    expect(result.source).toEqual({ columns: 'default', legalLinks: 'default' });
    expect(result.columns.map((column) => column.label)).toEqual(
      ATAI_FOOTER_COLUMNS.map((column) => column.label)
    );
    expect(result.columns[0]?.links.map((link) => link.href)).toEqual(
      ATAI_FOOTER_COLUMNS[0]?.children.map((link) => link.href)
    );
    expect(result.legalLinks.map((link) => link.label)).toEqual(
      ATAI_FOOTER_LEGAL_LINKS.map((link) => link.label)
    );
    expect(result.legalLinks.map((link) => link.label)).not.toContain('Terms of Service');
    const newsletter = result.columns
      .flatMap((column) => column.links)
      .find((link) => link.label === 'Newsletter');
    expect(newsletter?.external).toBe(true);
    const contact = result.columns
      .flatMap((column) => column.links)
      .find((link) => link.label === 'Contact Us');
    expect(contact?.href).toBe('https://allthingsai.org/contact');
    expect(contact?.external).toBe(false);
    expect(result.blurb).toBeNull();
    expect(result.regionLine).toBeNull();
    expect(JSON.stringify(result)).not.toContain('Powered by ConferenceOS');
    expect(JSON.stringify(result)).not.toContain('conferenceos.io');
  });

  it('reports saved rows, including hidden links, as source db', async () => {
    seedSavedFooter();
    store.rows.push({
      id: 'hidden-link',
      scope: 'SITE',
      placement: 'FOOTER',
      eventId: null,
      parentId: 'old-col',
      label: 'Hidden',
      href: '/speakers',
      external: false,
      visible: false,
      order: 1,
    });
    const result = await getSiteFooterTool({}, cosAdmin, null);
    expect(result.source).toEqual({ columns: 'db', legalLinks: 'db' });
    expect(result.columns.map((column) => column.label)).toEqual(['Old column']);
    expect(result.columns[0]?.links.map((link) => link.label)).toEqual(['Old link', 'Hidden']);
    expect(result.columns[0]?.links[1]?.visible).toBe(false);
    expect(result.legalLinks.map((link) => link.label)).toEqual(['Old legal']);
    expect(result.blurb).toBe('Saved blurb');
    expect(result.regionLine).toBe('Durham');
    expect(result.columns.map((column) => column.label)).not.toContain('Community');
  });
});

describe('update_site_footer (#2283)', () => {
  it('rejects an event-scoped key with no write', async () => {
    seedSavedFooter();
    await expect(
      updateSiteFooterTool({ columns: VALID_COLUMNS }, eventScopedCos, null)
    ).rejects.toThrow(/event-scoped/);
    expect(store.reads).toBe(0);
    expect(footerRows().map((row) => row.id)).toEqual(['old-col', 'old-link']);
    expect(store.org?.blurb).toBe('Saved blurb');
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('rejects an insufficient role with no write', async () => {
    seedSavedFooter();
    await expect(
      updateSiteFooterTool({ columns: VALID_COLUMNS }, systemEventAdmin, null)
    ).rejects.toThrow(/Conference OS Administrator/);
    expect(store.reads).toBe(0);
    expect(footerRows().map((row) => row.label)).toEqual(['Old column', 'Old link']);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('rejects a Clerk principal with no write', async () => {
    seedSavedFooter();
    const clerk: McpAuthContext = {
      ...systemEventAdmin,
      principalType: 'CLERK',
      clerkUserId: 'user_1',
    };
    await expect(updateSiteFooterTool({ columns: VALID_COLUMNS }, clerk, null)).rejects.toThrow(
      /event-scoped|Conference OS Administrator/
    );
    expect(store.reads).toBe(0);
    expect(footerRows().some((row) => row.label === 'Old column')).toBe(true);
  });

  it('rejects a Clerk principal even when the role can reach system tools', async () => {
    seedSavedFooter();
    const clerk: McpAuthContext = {
      ...cosAdmin,
      principalType: 'CLERK',
      clerkUserId: 'user_1',
    };
    await expect(updateSiteFooterTool({ columns: VALID_COLUMNS }, clerk, null)).rejects.toThrow(
      /Conference OS Administrator/
    );
    expect(store.reads).toBe(0);
    expect(footerRows().map((row) => row.id)).toEqual(['old-col', 'old-link']);
  });

  it('rejects an invalid href and leaves the saved footer in place', async () => {
    seedSavedFooter();
    await expect(
      updateSiteFooterTool(
        {
          columns: [
            column('Conference', [
              { label: 'Fine', href: '/about' },
              { label: 'Evil', href: '//evil.com' },
            ]),
          ],
          legalLinks: [{ label: 'Privacy', href: '/privacy' }],
          blurb: 'Should not save',
        },
        cosAdmin,
        null
      )
    ).rejects.toThrow(/protocol-relative/i);
    expect(store.reads).toBe(0);
    expect(store.rows.map((row) => row.id)).toEqual(['old-col', 'old-link', 'old-legal']);
    expect(store.org?.blurb).toBe('Saved blurb');
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it('rejects a bad legal link without replacing the columns', async () => {
    seedSavedFooter();
    await expect(
      updateSiteFooterTool(
        {
          columns: VALID_COLUMNS,
          legalLinks: [{ label: 'Script', href: 'data:text/html,hi' }],
        },
        cosAdmin,
        null
      )
    ).rejects.toThrow(/data:/i);
    expect(store.reads).toBe(0);
    expect(footerRows().map((row) => row.label)).toEqual(['Old column', 'Old link']);
    expect(store.rows.some((row) => row.id === 'old-legal')).toBe(true);
  });

  it('rejects Powered by ConferenceOS as an editable field and writes nothing', async () => {
    seedSavedFooter();
    await expect(
      updateSiteFooterTool(
        { columns: VALID_COLUMNS, poweredBy: 'https://conferenceos.io' },
        cosAdmin,
        null
      )
    ).rejects.toThrow(/Unknown field: poweredBy/);
    expect(store.reads).toBe(0);
    expect(store.rows.map((row) => row.id)).toEqual(['old-col', 'old-link', 'old-legal']);
  });

  it('replaces the whole footer, keeps omitted legal links, and audits inside the transaction', async () => {
    seedSavedFooter();
    const result = await updateSiteFooterTool({ columns: VALID_COLUMNS }, cosAdmin, null);

    expect(result.source).toEqual({ columns: 'db', legalLinks: 'db' });
    expect(result.columns.map((item) => item.label)).toEqual(['Conference', 'Connect']);
    expect(result.columns[0]?.links.map((link) => link.label)).toEqual(['Meetups', 'About']);
    expect(result.columns[0]?.links[0]).toEqual(
      expect.objectContaining({
        href: 'https://allthingsai.org/meetups',
        external: false,
        visible: true,
      })
    );
    expect(result.columns[0]?.links[1]?.visible).toBe(false);
    expect(result.columns[1]?.links[1]?.external).toBe(true);
    expect(result.legalLinks.map((link) => link.label)).toEqual(['Old legal']);
    expect(result.blurb).toBe('Saved blurb');
    expect(result.regionLine).toBe('Durham');
    expect(footerRows().map((row) => row.id)).not.toContain('old-col');
    expect(footerRows().map((row) => row.id)).not.toContain('old-link');
    expect(result.columns.map((item) => item.id)).toEqual(
      footerRows()
        .filter((row) => row.parentId === null)
        .sort((a, b) => a.order - b.order)
        .map((row) => row.id)
    );
    expect(store.rows.some((row) => row.placement === 'FOOTER' && row.scope === 'EVENT')).toBe(
      false
    );
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'MCP_UPDATE_SITE_FOOTER',
          entityType: 'site_footer',
          actorType: 'API_KEY',
          actorId: 'key_cos',
          diff: expect.objectContaining({
            before: expect.objectContaining({
              columns: [expect.objectContaining({ label: 'Old column' })],
            }),
            after: expect.objectContaining({
              columns: [
                expect.objectContaining({ label: 'Conference' }),
                expect.objectContaining({ label: 'Connect' }),
              ],
            }),
          }),
        }),
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/', 'layout');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/[eventSlug]', 'layout');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/organizer/admin/navigation');
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('Powered by ConferenceOS');
  });

  it('clears the blurb and leaves the region line when only blurb is null', async () => {
    seedSavedFooter();
    const result = await updateSiteFooterTool(
      { columns: VALID_COLUMNS, blurb: null },
      cosAdmin,
      null
    );
    expect(result.blurb).toBeNull();
    expect(result.regionLine).toBe('Durham');
    expect(store.org).toEqual({ id: 'org-1', blurb: null, location: 'Durham' });
    expect(mocks.revalidateTag).toHaveBeenCalledWith(ORG_ROOT_BRANDING_CACHE_TAG, { expire: 0 });
  });

  it('treats a blank region line as a clear', async () => {
    seedSavedFooter();
    const result = await updateSiteFooterTool(
      { columns: VALID_COLUMNS, regionLine: '   ' },
      cosAdmin,
      null
    );
    expect(result.regionLine).toBeNull();
    expect(store.org?.location).toBeNull();
    expect(store.org?.blurb).toBe('Saved blurb');
  });

  it('rolls the footer back when the audit insert throws', async () => {
    seedSavedFooter();
    mocks.auditLogCreate.mockRejectedValueOnce(new Error('audit down'));
    await expect(
      updateSiteFooterTool({ columns: VALID_COLUMNS, blurb: 'New blurb' }, cosAdmin, null)
    ).rejects.toThrow(/audit down/);
    expect(store.rows.map((row) => row.id)).toEqual(['old-col', 'old-link', 'old-legal']);
    expect(store.org?.blurb).toBe('Saved blurb');
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('deletes saved columns when columns is empty, which reads back as the built-in list', async () => {
    seedSavedFooter();
    const result = await updateSiteFooterTool({ columns: [] }, cosAdmin, null);
    expect(result.source.columns).toBe('default');
    expect(result.columns.map((item) => item.label)).toEqual(
      ATAI_FOOTER_COLUMNS.map((item) => item.label)
    );
    expect(store.rows.some((row) => row.placement === 'FOOTER')).toBe(false);
    expect(result.source.legalLinks).toBe('db');
    expect(result.legalLinks.map((link) => link.label)).toEqual(['Old legal']);
  });

  it('deletes legal rows when legalLinks is an empty array, which reads back as the built-in list', async () => {
    seedSavedFooter();
    const result = await updateSiteFooterTool(
      { columns: VALID_COLUMNS, legalLinks: [] },
      cosAdmin,
      null
    );
    expect(result.source.legalLinks).toBe('default');
    expect(result.legalLinks.map((link) => link.label)).toEqual(
      ATAI_FOOTER_LEGAL_LINKS.map((link) => link.label)
    );
    expect(store.rows.some((row) => row.placement === 'FOOTER_LEGAL')).toBe(false);
    expect(result.source.columns).toBe('db');
  });
});

describe('replaceSiteFooterNav server action (#2283)', () => {
  it('requires an admin cookie before any write', async () => {
    seedSavedFooter();
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    await expect(replaceSiteFooterNav({ columns: VALID_COLUMNS })).rejects.toThrow(/unauthorized/);
    expect(store.rows.map((row) => row.id)).toEqual(['old-col', 'old-link', 'old-legal']);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('uses the shared replace after requireAdmin and does not write an MCP audit row', async () => {
    seedSavedFooter();
    const result = await replaceSiteFooterNav({
      columns: VALID_COLUMNS,
      blurb: 'From the admin',
    });
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true });
    expect(footerRows().some((row) => row.label === 'Conference')).toBe(true);
    expect(footerRows().some((row) => row.label === 'Old column')).toBe(false);
    expect(store.org?.blurb).toBe('From the admin');
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/', 'layout');
    expect(mocks.revalidateTag).toHaveBeenCalledWith(ORG_ROOT_BRANDING_CACHE_TAG, { expire: 0 });
  });
});
