/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * MCP karma activity tools (#1066).
 *
 * list_ / create_ / update_karma_activity let an agent define a full
 * community-action set for a tenant. Write tools are system-tier (catalog
 * is site-wide) and audited like create_event.
 */

import { Prisma, type KarmaFulfillment } from '@prisma/client';
import { prisma } from './db';
import {
  mcpAuditActor,
  type McpAuthContext,
  type McpToolTier,
} from './mcp-acl';

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) => Promise<unknown>;

export interface McpKarmaToolFragment {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<
      string,
      {
        type: string;
        description?: string;
        items?: { type: string };
      }
    >;
    required?: string[];
  };
  behaviorSummary: string;
  tier: McpToolTier;
  write: boolean;
  handler: ToolHandler;
}

const FULFILLMENTS = ['CLICK_OUT', 'IN_APP', 'AUTOMATIC'] as const;

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function reqStr(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== 'string' || !v.trim()) {
    throw new Error(`Missing required parameter: ${key}`);
  }
  return v.trim();
}

function optBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return undefined;
}

function optInt(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v)) {
    return v;
  }
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n) && Number.isInteger(n)) return n;
  }
  return undefined;
}

function normalizeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

function parseFulfillment(v: unknown): KarmaFulfillment | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const upper = v.trim().toUpperCase();
  if ((FULFILLMENTS as readonly string[]).includes(upper)) {
    return upper as KarmaFulfillment;
  }
  throw new Error(
    `fulfillment must be one of ${FULFILLMENTS.join(', ')} (got ${v})`
  );
}

function parseProviderConfig(
  v: unknown
): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
  if (v === undefined) return undefined;
  if (v === null) return Prisma.JsonNull;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as Prisma.InputJsonValue;
    } catch {
      throw new Error('providerConfig must be a JSON object or null');
    }
  }
  if (typeof v === 'object') {
    return v as Prisma.InputJsonValue;
  }
  throw new Error('providerConfig must be a JSON object or null');
}

async function auditKarmaWrite(
  ctx: McpAuthContext,
  action: string,
  entityId: string,
  diff: Record<string, unknown>
) {
  const actor = mcpAuditActor(ctx);
  await prisma.auditLog.create({
    data: {
      actorType: actor.actorType,
      actorId: actor.actorId,
      action,
      entityType: 'KarmaActivity',
      entityId,
      diff: {
        ...diff,
        principalType: ctx.principalType ?? 'API_KEY',
      } as Prisma.InputJsonValue,
    },
  });
}

const ACTIVITY_SELECT = {
  id: true,
  key: true,
  label: true,
  points: true,
  description: true,
  eventDescription: true,
  isOneTime: true,
  fulfillment: true,
  targetUrl: true,
  providerKey: true,
  providerConfig: true,
  incentiveCopy: true,
  category: true,
  iconUrl: true,
  sortOrder: true,
  organizationId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * List karma activities. Optional filters: isActive, category, fulfillment,
 * organizationId (pass "null" string for site-wide only).
 */
export async function listKarmaActivityTool(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  _eventId: string | null
) {
  const where: Prisma.KarmaActivityWhereInput = {};
  const isActive = optBool(params.isActive);
  if (isActive !== undefined) where.isActive = isActive;
  const category = str(params.category)?.trim();
  if (category) where.category = category;
  const fulfillment = parseFulfillment(params.fulfillment);
  if (fulfillment) where.fulfillment = fulfillment;

  if ('organizationId' in params) {
    const orgRaw = params.organizationId;
    if (orgRaw === null || orgRaw === 'null' || orgRaw === '') {
      where.organizationId = null;
    } else if (typeof orgRaw === 'string' && orgRaw.trim()) {
      where.organizationId = orgRaw.trim();
    }
  }

  const rows = await prisma.karmaActivity.findMany({
    where,
    orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
    select: ACTIVITY_SELECT,
    take: 500,
  });

  return { count: rows.length, activities: rows };
}

/**
 * Create a karma activity catalog row (system / cos_admin).
 */
export async function createKarmaActivityTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const key = normalizeKey(reqStr(params, 'key'));
  const label = reqStr(params, 'label').slice(0, 120);
  const points = optInt(params.points);
  if (points == null || points < 0 || points > 100_000) {
    throw new Error('points must be a whole number 0–100000');
  }

  const data: Prisma.KarmaActivityCreateInput = {
    key,
    label,
    points,
    description: str(params.description)?.trim() || null,
    eventDescription: str(params.eventDescription)?.trim() || null,
    isOneTime: optBool(params.isOneTime) === true,
    fulfillment: parseFulfillment(params.fulfillment) ?? null,
    targetUrl: str(params.targetUrl)?.trim() || null,
    providerKey: str(params.providerKey)?.trim() || null,
    incentiveCopy: str(params.incentiveCopy)?.trim() || null,
    category: str(params.category)?.trim() || null,
    iconUrl: str(params.iconUrl)?.trim() || null,
    sortOrder: optInt(params.sortOrder) ?? 0,
    isActive: optBool(params.isActive) !== false,
  };

  const providerConfig = parseProviderConfig(params.providerConfig);
  if (providerConfig !== undefined) {
    data.providerConfig = providerConfig;
  }

  const orgId = str(params.organizationId)?.trim();
  if (orgId) {
    data.organization = { connect: { id: orgId } };
  }

  try {
    const created = await prisma.karmaActivity.create({
      data,
      select: ACTIVITY_SELECT,
    });
    await auditKarmaWrite(ctx, 'karma_activity.create', created.id, {
      key: created.key,
      label: created.label,
      points: created.points,
      fulfillment: created.fulfillment,
      isOneTime: created.isOneTime,
    });
    return created;
  } catch (err) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === 'P2002'
    ) {
      throw new Error(`Karma activity key already exists: ${key}`);
    }
    throw err;
  }
}

/**
 * Update an existing karma activity by id or key.
 */
export async function updateKarmaActivityTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const id = str(params.id)?.trim();
  const keyParam = str(params.key)?.trim();
  if (!id && !keyParam) {
    throw new Error('Provide id or key to identify the activity');
  }

  const existing = id
    ? await prisma.karmaActivity.findUnique({ where: { id } })
    : await prisma.karmaActivity.findUnique({
        where: { key: normalizeKey(keyParam!) },
      });

  if (!existing) {
    throw new Error('Karma activity not found');
  }

  const data: Prisma.KarmaActivityUpdateInput = {};

  if (params.label !== undefined) {
    const label = str(params.label)?.trim().slice(0, 120);
    if (!label) throw new Error('label cannot be empty');
    data.label = label;
  }
  if (params.points !== undefined) {
    const points = optInt(params.points);
    if (points == null || points < 0 || points > 100_000) {
      throw new Error('points must be a whole number 0–100000');
    }
    data.points = points;
  }
  if (params.description !== undefined) {
    data.description = str(params.description)?.trim() || null;
  }
  if (params.eventDescription !== undefined) {
    data.eventDescription = str(params.eventDescription)?.trim() || null;
  }
  if (params.isOneTime !== undefined) {
    data.isOneTime = optBool(params.isOneTime) === true;
  }
  if (params.fulfillment !== undefined) {
    data.fulfillment =
      params.fulfillment === null
        ? null
        : parseFulfillment(params.fulfillment) ?? null;
  }
  if (params.targetUrl !== undefined) {
    data.targetUrl = str(params.targetUrl)?.trim() || null;
  }
  if (params.providerKey !== undefined) {
    data.providerKey = str(params.providerKey)?.trim() || null;
  }
  if (params.providerConfig !== undefined) {
    data.providerConfig = parseProviderConfig(params.providerConfig);
  }
  if (params.incentiveCopy !== undefined) {
    data.incentiveCopy = str(params.incentiveCopy)?.trim() || null;
  }
  if (params.category !== undefined) {
    data.category = str(params.category)?.trim() || null;
  }
  if (params.iconUrl !== undefined) {
    data.iconUrl = str(params.iconUrl)?.trim() || null;
  }
  if (params.sortOrder !== undefined) {
    data.sortOrder = optInt(params.sortOrder) ?? existing.sortOrder;
  }
  if (params.isActive !== undefined) {
    data.isActive = optBool(params.isActive) === true;
  }
  if (params.organizationId !== undefined) {
    const orgId = str(params.organizationId)?.trim();
    if (!orgId || orgId === 'null') {
      data.organization = { disconnect: true };
    } else {
      data.organization = { connect: { id: orgId } };
    }
  }

  if (Object.keys(data).length === 0) {
    throw new Error('No updatable fields provided');
  }

  const updated = await prisma.karmaActivity.update({
    where: { id: existing.id },
    data,
    select: ACTIVITY_SELECT,
  });

  await auditKarmaWrite(ctx, 'karma_activity.update', updated.id, {
    key: updated.key,
    patch: data,
  });

  return updated;
}

export const MCP_KARMA_TOOLS: readonly McpKarmaToolFragment[] = [
  {
    name: 'list_karma_activity',
    description:
      'List karma activity catalog rows (points, fulfillment, one-time, URLs). Optional filters: isActive, category, fulfillment, organizationId.',
    inputSchema: {
      type: 'object',
      properties: {
        isActive: {
          type: 'boolean',
          description: 'Filter by active flag',
        },
        category: {
          type: 'string',
          description: 'e.g. social_follow, newsletter, community',
        },
        fulfillment: {
          type: 'string',
          description: 'CLICK_OUT | IN_APP | AUTOMATIC',
        },
        organizationId: {
          type: 'string',
          description:
            'Tenant id; pass null or "null" for site-wide rows only. Omit for all.',
        },
      },
    },
    behaviorSummary:
      'Returns catalog rows ordered by sortOrder. Read-only; no PII.',
    tier: 'read',
    write: false,
    handler: listKarmaActivityTool,
  },
  {
    name: 'create_karma_activity',
    description:
      'Create a karma activity (community follow, newsletter, etc.). Requires Conference OS Administrator. Set targetUrl / providerConfig for signup-step rows.',
    inputSchema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'Stable snake_case key (unique)',
        },
        label: { type: 'string' },
        points: { type: 'number', description: 'Whole points 0–100000' },
        description: { type: 'string' },
        eventDescription: { type: 'string' },
        isOneTime: {
          type: 'boolean',
          description: 'If true, award at most once per user',
        },
        fulfillment: {
          type: 'string',
          description: 'CLICK_OUT | IN_APP | AUTOMATIC',
        },
        targetUrl: {
          type: 'string',
          description: 'CLICK_OUT destination URL',
        },
        providerKey: {
          type: 'string',
          description: 'e.g. beehiiv for IN_APP newsletter',
        },
        providerConfig: {
          type: 'string',
          description: 'JSON object, e.g. {"publicationId":"pub_…"}',
        },
        incentiveCopy: { type: 'string' },
        category: { type: 'string' },
        iconUrl: { type: 'string' },
        sortOrder: { type: 'number' },
        organizationId: {
          type: 'string',
          description: 'Optional tenant scope; omit for site-wide',
        },
        isActive: { type: 'boolean' },
      },
      required: ['key', 'label', 'points'],
    },
    behaviorSummary:
      'Inserts KarmaActivity. Audits create. Fails on duplicate key. cos_admin only.',
    tier: 'system',
    write: true,
    handler: createKarmaActivityTool,
  },
  {
    name: 'update_karma_activity',
    description:
      'Update a karma activity by id or key (points, URLs, fulfillment, active, incentive copy). Requires Conference OS Administrator.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Activity id (preferred)' },
        key: {
          type: 'string',
          description: 'Activity key when id is unknown',
        },
        label: { type: 'string' },
        points: { type: 'number' },
        description: { type: 'string' },
        eventDescription: { type: 'string' },
        isOneTime: { type: 'boolean' },
        fulfillment: { type: 'string' },
        targetUrl: { type: 'string' },
        providerKey: { type: 'string' },
        providerConfig: { type: 'string' },
        incentiveCopy: { type: 'string' },
        category: { type: 'string' },
        iconUrl: { type: 'string' },
        sortOrder: { type: 'number' },
        organizationId: { type: 'string' },
        isActive: { type: 'boolean' },
      },
    },
    behaviorSummary:
      'Allowlisted patch of KarmaActivity. Audits update. cos_admin only.',
    tier: 'system',
    write: true,
    handler: updateKarmaActivityTool,
  },
];
