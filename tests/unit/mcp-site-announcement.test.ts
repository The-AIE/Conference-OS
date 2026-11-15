/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  findUnique: vi.fn(),
  upsert: vi.fn(),
  audits: [] as Array<Record<string, unknown>>,
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/db', () => {
  const tx = {
    siteAnnouncement: {
      findUnique: store.findUnique,
      upsert: store.upsert,
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        store.audits.push(data);
      }),
    },
  };
  return {
    prisma: {
      ...tx,
      $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    },
  };
});
vi.mock('next/cache', () => ({
  revalidatePath: store.revalidatePath,
  revalidateTag: store.revalidateTag,
  unstable_cache: (fn: unknown) => fn,
}));

import type { McpAuthContext } from '@/lib/mcp-acl';
import { BY_NAME } from '@/lib/mcp-tools/registry';
import { getSiteAnnouncementTool, updateSiteAnnouncementTool } from '@/lib/mcp-tools/site-announcement';

const cosAdmin: McpAuthContext = {
  keyId: 'key_cos',
  eventId: null,
  scopes: ['mcp'],
  role: 'cos_admin',
  principalType: 'API_KEY',
};
const eventScoped: McpAuthContext = { ...cosAdmin, eventId: 'evt_1' };
const eventAdmin: McpAuthContext = { ...cosAdmin, role: 'event_admin' };

beforeEach(() => {
  store.row = null;
  store.audits = [];
  store.findUnique.mockReset().mockImplementation(async () => (store.row ? { ...store.row } : null));
  store.upsert
    .mockReset()
    .mockImplementation(async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
      store.row = store.row ? { ...store.row, ...update } : { ...create };
    });
  store.revalidateTag.mockClear();
  store.revalidatePath.mockClear();
});

describe('site announcement MCP tools', () => {
  it('registers both tools as system-tier, site-wide, with write on update only', () => {
    expect(BY_NAME.get('get_site_announcement')).toMatchObject({ tier: 'system', write: false, noEventTarget: true });
    expect(BY_NAME.get('update_site_announcement')).toMatchObject({ tier: 'system', write: true, noEventTarget: true });
  });

  it('reads disabled defaults when nothing is saved', async () => {
    const view = await getSiteAnnouncementTool({}, cosAdmin, null);
    expect(view.enabled).toBe(false);
    expect(view.preset).toBe('ORANGE');
  });

  it('refuses event-scoped keys and non-admin roles before touching the database', async () => {
    await expect(updateSiteAnnouncementTool({ enabled: false }, eventScoped, null)).rejects.toThrow(/event-scoped/);
    await expect(updateSiteAnnouncementTool({ enabled: false }, eventAdmin, null)).rejects.toThrow(/Administrator/);
    await expect(getSiteAnnouncementTool({}, eventScoped, null)).rejects.toThrow(/event-scoped/);
    // Not a read, not a write: a refused principal never reaches Prisma.
    expect(store.findUnique).not.toHaveBeenCalled();
    expect(store.upsert).not.toHaveBeenCalled();
    expect(store.row).toBeNull();
  });

  it('saves a patch, audits it in the same transaction, and invalidates the cache', async () => {
    const saved = await updateSiteAnnouncementTool(
      {
        eventId: '',
        enabled: true,
        headline: 'Example Conf 2027',
        message: 'Keep up to date with all the updates',
        detail: 'April 18–20, 2027, Example City, NC',
        linkLabel: 'Get 2027 updates',
        linkHref: '/events/example-conf-2027',
        preset: 'ORANGE',
      },
      cosAdmin,
      null
    );
    expect(saved).toMatchObject({ enabled: true, headline: 'Example Conf 2027', preset: 'ORANGE', align: 'CENTER' });
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0]).toMatchObject({ action: 'MCP_UPDATE_SITE_ANNOUNCEMENT', entityType: 'site_announcement' });
    expect(store.revalidateTag).toHaveBeenCalledWith('site-announcement', { expire: 0 });
  });

  it('keeps omitted fields and clears nulls on a later patch', async () => {
    await updateSiteAnnouncementTool({ enabled: true, headline: 'A', detail: 'D' }, cosAdmin, null);
    const next = await updateSiteAnnouncementTool({ detail: null, align: 'LEFT' }, cosAdmin, null);
    expect(next).toMatchObject({ enabled: true, headline: 'A', detail: null, align: 'LEFT' });
  });

  it('writes nothing when validation fails', async () => {
    await expect(updateSiteAnnouncementTool({ enabled: true }, cosAdmin, null)).rejects.toThrow(/needs a headline/);
    await expect(
      updateSiteAnnouncementTool(
        { headline: 'x', preset: 'CUSTOM', backgroundColor: '#EF8B39', textColor: '#FFFFFF' },
        cosAdmin,
        null
      )
    ).rejects.toThrow(/contrast/);
    await expect(updateSiteAnnouncementTool({ linkHref: '/events/example-conf-2027' }, cosAdmin, null)).rejects.toThrow(/together/);
    expect(store.row).toBeNull();
    expect(store.audits).toHaveLength(0);
    expect(store.revalidateTag).not.toHaveBeenCalled();
  });
});
