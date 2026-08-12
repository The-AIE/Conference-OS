/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  auditCreate: vi.fn(),
  organizationFindFirst: vi.fn(),
}));

vi.mock('../../src/lib/db', () => ({
  prisma: {
    karmaActivity: {
      findMany: mocks.findMany,
      findUnique: mocks.findUnique,
      create: mocks.create,
      update: mocks.update,
    },
    organization: { findFirst: mocks.organizationFindFirst },
    auditLog: { create: mocks.auditCreate },
  },
}));

import {
  createKarmaActivityTool,
  listKarmaActivityTool,
  updateKarmaActivityTool,
  MCP_KARMA_TOOLS,
} from '../../src/lib/mcp-karma';
import { MCP_TOOLS, toolsForRole } from '../../src/lib/mcp-server';
import type { McpAuthContext } from '../../src/lib/mcp-acl';

const adminCtx: McpAuthContext = {
  keyId: 'k1',
  eventId: null,
  scopes: ['mcp'],
  role: 'cos_admin',
};

const eventCtx: McpAuthContext = {
  keyId: 'k2',
  eventId: 'evt_1',
  scopes: ['mcp'],
  role: 'event_admin',
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('MCP karma tools registry', () => {
  it('registers list/create/update_karma_activity', () => {
    const names = MCP_KARMA_TOOLS.map((t) => t.name).sort();
    expect(names).toEqual([
      'create_karma_activity',
      'list_karma_activity',
      'update_karma_activity',
    ]);
    const toolNames = MCP_TOOLS.map((t) => t.name);
    expect(toolNames).toContain('list_karma_activity');
    expect(toolNames).toContain('create_karma_activity');
    expect(toolNames).toContain('update_karma_activity');
  });

  it('exposes list to any role and writes only to cos_admin', () => {
    const speaker = toolsForRole('speaker_admin').map((t) => t.name);
    expect(speaker).toContain('list_karma_activity');
    expect(speaker).not.toContain('create_karma_activity');

    const cos = toolsForRole('cos_admin').map((t) => t.name);
    expect(cos).toContain('create_karma_activity');
    expect(cos).toContain('update_karma_activity');
  });
});

describe('list/create/update handlers', () => {
  it('list_karma_activity returns catalog rows', async () => {
    mocks.findMany.mockResolvedValueOnce([
      { id: '1', key: 'follow_x', points: 15 },
    ]);
    const result = (await listKarmaActivityTool(
      { isActive: true },
      adminCtx,
      null
    )) as { count: number; activities: unknown[] };
    expect(result.count).toBe(1);
    expect(mocks.findMany).toHaveBeenCalled();
    expect(mocks.findMany.mock.calls[0][0].take).toBe(101);
  });

  it('scopes non-system readers to the deployment organization', async () => {
    mocks.organizationFindFirst.mockResolvedValueOnce({ id: 'org_1' });
    mocks.findMany.mockResolvedValueOnce([]);

    await listKarmaActivityTool({}, eventCtx, 'evt_1');

    expect(mocks.findMany.mock.calls[0][0].where.OR).toEqual([
      { organizationId: null },
      { organizationId: 'org_1' },
    ]);
  });

  it('create_karma_activity inserts and audits', async () => {
    mocks.create.mockResolvedValueOnce({
      id: 'act_1',
      key: 'follow_x',
      label: 'Follow X',
      points: 15,
      fulfillment: 'CLICK_OUT',
      isOneTime: true,
    });
    const created = await createKarmaActivityTool(
      {
        key: 'Follow X!',
        label: 'Follow X',
        points: 15,
        isOneTime: true,
        fulfillment: 'CLICK_OUT',
        targetUrl: 'https://x.com/org',
      },
      adminCtx,
      null
    );
    expect(created).toMatchObject({ id: 'act_1', key: 'follow_x' });
    expect(mocks.create.mock.calls[0][0].data.key).toBe('follow_x');
    expect(mocks.auditCreate).toHaveBeenCalled();
  });

  it('defaults user-facing actions to one-time and automatic actions to repeatable', async () => {
    mocks.create
      .mockResolvedValueOnce({ id: 'act_click', key: 'follow_x' })
      .mockResolvedValueOnce({ id: 'act_auto', key: 'session_checkin' });

    await createKarmaActivityTool(
      {
        key: 'follow_x',
        label: 'Follow X',
        points: 15,
        fulfillment: 'CLICK_OUT',
        targetUrl: 'https://x.com/org',
      },
      adminCtx,
      null
    );
    await createKarmaActivityTool(
      {
        key: 'session_checkin',
        label: 'Session check-in',
        points: 5,
        fulfillment: 'AUTOMATIC',
      },
      adminCtx,
      null
    );

    expect(mocks.create.mock.calls[0][0].data.isOneTime).toBe(true);
    expect(mocks.create.mock.calls[1][0].data.isOneTime).toBe(false);
  });

  it('rejects unsafe click URLs and malformed scalar parameters', async () => {
    await expect(
      createKarmaActivityTool(
        {
          key: 'bad_link',
          label: 'Bad',
          points: 1,
          targetUrl: 'javascript:alert(1)',
        },
        adminCtx,
        null
      )
    ).rejects.toThrow('absolute HTTPS URL');

    await expect(
      createKarmaActivityTool(
        { key: 'bad_bool', label: 'Bad', points: 1, isActive: 'yes' },
        adminCtx,
        null
      )
    ).rejects.toThrow('isActive must be a boolean');
  });

  it('update_karma_activity patches by key', async () => {
    mocks.findUnique.mockResolvedValueOnce({
      id: 'act_1',
      key: 'follow_x',
      sortOrder: 10,
    });
    mocks.update.mockResolvedValueOnce({
      id: 'act_1',
      key: 'follow_x',
      isActive: true,
      targetUrl: 'https://x.com/new',
    });
    const updated = await updateKarmaActivityTool(
      {
        key: 'follow_x',
        targetUrl: 'https://x.com/new',
        isActive: true,
      },
      adminCtx,
      null
    );
    expect(updated).toMatchObject({ targetUrl: 'https://x.com/new' });
    expect(mocks.auditCreate).toHaveBeenCalled();
    expect(mocks.auditCreate.mock.calls[0][0].data.diff.patch).toEqual({
      targetUrl: 'https://x.com/new',
      isActive: true,
    });
  });

  it('rejects malformed update booleans and integers', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'act_1',
      key: 'follow_x',
      sortOrder: 10,
    });
    await expect(
      updateKarmaActivityTool(
        { key: 'follow_x', isOneTime: 1 },
        adminCtx,
        null
      )
    ).rejects.toThrow('isOneTime must be a boolean');
    await expect(
      updateKarmaActivityTool(
        { key: 'follow_x', sortOrder: 'later' },
        adminCtx,
        null
      )
    ).rejects.toThrow('sortOrder must be a whole number');
  });
});
