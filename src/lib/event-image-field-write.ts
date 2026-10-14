/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2278: set exactly one event image URL.
 *
 * This is deliberately NOT `writeEventPageConfig` /
 * `writeEventPageSectionsAtomically`. That writer deletes and recreates
 * every EventPageSection row. An image upload must not rebuild the
 * public page's section order.
 *
 * The URL is still run through the same normalizer the organizer field
 * uses (`normalizeOptionalHttpUrl` for hero, logo, and banner;
 * `normalizeOptionalUrlOrSitePath` for heroPoster and sizzlePoster).
 * The write is a compare-and-swap on the target row's own updatedAt:
 * EventPageConfig for hero / heroPoster / logo, Event for banner /
 * sizzlePoster. Zero rows updated is a conflict.
 *
 * When `audit` is set, its AuditLog row is inserted on that same
 * transaction, after the field write. A throw from the insert rejects
 * the transaction, so the field write rolls back with it.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from './db';
import type { EventImageFieldKind } from './event-image-upload';
import {
  normalizeOptionalUrlOrSitePath,
  sameInstant,
} from './event-page-config-write';
import type { McpAuthContext } from './mcp-acl';
import { auditLogCreateData } from './mcp-tools/_shared';
import { normalizeOptionalHttpUrl } from './url-validation';

export const EVENT_IMAGE_FIELD_CONFLICT_MESSAGE =
  'The image field was updated elsewhere. Reload and try again.';

export type EventImageAppliedField =
  | 'heroImageUrl'
  | 'heroPosterUrl'
  | 'logoUrl'
  | 'bannerUrl'
  | 'sizzlePosterUrl';

export type EventImageFieldTarget = {
  store: 'config' | 'event';
  field: EventImageAppliedField;
  label: string;
  /** heroPoster and sizzlePoster also accept a site-relative path. */
  allowSitePath: boolean;
};

const TARGETS: Record<EventImageFieldKind, EventImageFieldTarget> = {
  hero: {
    store: 'config',
    field: 'heroImageUrl',
    label: 'Hero image URL',
    allowSitePath: false,
  },
  heroPoster: {
    store: 'config',
    field: 'heroPosterUrl',
    label: 'Hero background poster URL',
    allowSitePath: true,
  },
  logo: {
    store: 'config',
    field: 'logoUrl',
    label: 'Public page logo URL',
    allowSitePath: false,
  },
  banner: {
    store: 'event',
    field: 'bannerUrl',
    label: 'Banner URL',
    allowSitePath: false,
  },
  sizzlePoster: {
    store: 'event',
    field: 'sizzlePosterUrl',
    label: 'Sizzle poster URL',
    allowSitePath: true,
  },
};

export function eventImageFieldTarget(kind: EventImageFieldKind): EventImageFieldTarget {
  return TARGETS[kind];
}

export function normalizeEventImageFieldUrl(
  kind: EventImageFieldKind,
  url: string
): string {
  const target = TARGETS[kind];
  const normalized = target.allowSitePath
    ? normalizeOptionalUrlOrSitePath(url, target.label, 'image')
    : normalizeOptionalHttpUrl(url, { label: target.label, kind: 'image' });
  if (!normalized) {
    throw new Error(`${target.label} was rejected by the image URL validator.`);
  }
  return normalized;
}

export type EventImageFieldWriteResult = {
  appliedField: EventImageAppliedField;
  updatedAt: Date;
  entityType: 'event_page_config' | 'event';
  entityId: string;
};

/**
 * Audit row inserted on the field-write transaction. `diff` may close
 * over the caller, or be a function of the written row when it needs
 * `appliedField` / `entityId`.
 */
export type EventImageFieldAudit = {
  ctx: McpAuthContext;
  action: string;
  diff:
    | Record<string, unknown>
    | ((
        written: Pick<EventImageFieldWriteResult, 'entityType' | 'entityId' | 'appliedField'>
      ) => Record<string, unknown>);
};

async function writeAuditOnSameTx(
  tx: Prisma.TransactionClient,
  result: EventImageFieldWriteResult,
  audit: EventImageFieldAudit | undefined
): Promise<EventImageFieldWriteResult> {
  if (audit) {
    const ctx = audit.ctx;
    const action = audit.action;
    const diff = typeof audit.diff === 'function' ? audit.diff(result) : audit.diff;
    await tx.auditLog.create({
      data: auditLogCreateData(ctx, action, result.entityType, result.entityId, diff),
    });
  }
  return result;
}

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

type ConfigImageData =
  | { heroImageUrl: string }
  | { heroPosterUrl: string }
  | { logoUrl: string };

type EventImageData = { bannerUrl: string } | { sizzlePosterUrl: string };

function configData(
  field: 'heroImageUrl' | 'heroPosterUrl' | 'logoUrl',
  url: string
): ConfigImageData {
  switch (field) {
    case 'heroImageUrl':
      return { heroImageUrl: url };
    case 'heroPosterUrl':
      return { heroPosterUrl: url };
    case 'logoUrl':
      return { logoUrl: url };
  }
}

function eventData(
  field: 'bannerUrl' | 'sizzlePosterUrl',
  url: string
): EventImageData {
  switch (field) {
    case 'bannerUrl':
      return { bannerUrl: url };
    case 'sizzlePosterUrl':
      return { sizzlePosterUrl: url };
  }
}

/**
 * Write one image URL. `expectedUpdatedAt` null means the config row must
 * not exist yet (create). A Date must still equal the target row's
 * updatedAt. This function never reads or writes EventPageSection.
 */
export async function writeEventImageField(args: {
  eventId: string;
  kind: EventImageFieldKind;
  url: string;
  expectedUpdatedAt: Date | null;
  /**
   * When set, the AuditLog row is created on the same transaction as the
   * field write. A rejection here rolls the field back.
   */
  audit?: EventImageFieldAudit;
}): Promise<EventImageFieldWriteResult> {
  const target = TARGETS[args.kind];
  const normalized = normalizeEventImageFieldUrl(args.kind, args.url);

  if (target.store === 'event') {
    return writeEventColumn({
      eventId: args.eventId,
      field: target.field as 'bannerUrl' | 'sizzlePosterUrl',
      url: normalized,
      expectedUpdatedAt: args.expectedUpdatedAt,
      audit: args.audit,
    });
  }

  return writeConfigColumn({
    eventId: args.eventId,
    field: target.field as 'heroImageUrl' | 'heroPosterUrl' | 'logoUrl',
    url: normalized,
    expectedUpdatedAt: args.expectedUpdatedAt,
    audit: args.audit,
  });
}

async function writeConfigColumn(args: {
  eventId: string;
  field: 'heroImageUrl' | 'heroPosterUrl' | 'logoUrl';
  url: string;
  expectedUpdatedAt: Date | null;
  audit?: EventImageFieldAudit;
}): Promise<EventImageFieldWriteResult> {
  const data = configData(args.field, args.url);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.eventPageConfig.findUnique({
      where: { eventId: args.eventId },
      select: { id: true, updatedAt: true },
    });
    if (!existing) {
      if (args.expectedUpdatedAt !== null) {
        throw new Error(EVENT_IMAGE_FIELD_CONFLICT_MESSAGE);
      }
      let created: { id: string; updatedAt: Date };
      try {
        created = await tx.eventPageConfig.create({
          data: { eventId: args.eventId, ...data },
          select: { id: true, updatedAt: true },
        });
      } catch (error) {
        if (isUniqueConflict(error)) {
          throw new Error(EVENT_IMAGE_FIELD_CONFLICT_MESSAGE);
        }
        throw error;
      }
      return writeAuditOnSameTx(
        tx,
        {
          appliedField: args.field,
          updatedAt: created.updatedAt,
          entityType: 'event_page_config' as const,
          entityId: created.id,
        },
        args.audit
      );
    }
    if (
      args.expectedUpdatedAt === null ||
      !sameInstant(existing.updatedAt, args.expectedUpdatedAt)
    ) {
      throw new Error(EVENT_IMAGE_FIELD_CONFLICT_MESSAGE);
    }
    const updated = await tx.eventPageConfig.updateMany({
      where: { eventId: args.eventId, updatedAt: args.expectedUpdatedAt },
      data,
    });
    if (updated.count !== 1) {
      throw new Error(EVENT_IMAGE_FIELD_CONFLICT_MESSAGE);
    }
    const row = await tx.eventPageConfig.findUnique({
      where: { eventId: args.eventId },
      select: { id: true, updatedAt: true },
    });
    if (!row) throw new Error(EVENT_IMAGE_FIELD_CONFLICT_MESSAGE);
    return writeAuditOnSameTx(
      tx,
      {
        appliedField: args.field,
        updatedAt: row.updatedAt,
        entityType: 'event_page_config' as const,
        entityId: row.id,
      },
      args.audit
    );
  });
}

async function writeEventColumn(args: {
  eventId: string;
  field: 'bannerUrl' | 'sizzlePosterUrl';
  url: string;
  expectedUpdatedAt: Date | null;
  audit?: EventImageFieldAudit;
}): Promise<EventImageFieldWriteResult> {
  const data = eventData(args.field, args.url);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.event.findUnique({
      where: { id: args.eventId },
      select: { id: true, updatedAt: true },
    });
    if (!existing) throw new Error('Event not found');
    if (
      args.expectedUpdatedAt === null ||
      !sameInstant(existing.updatedAt, args.expectedUpdatedAt)
    ) {
      throw new Error(EVENT_IMAGE_FIELD_CONFLICT_MESSAGE);
    }
    const updated = await tx.event.updateMany({
      where: { id: args.eventId, updatedAt: args.expectedUpdatedAt },
      data,
    });
    if (updated.count !== 1) {
      throw new Error(EVENT_IMAGE_FIELD_CONFLICT_MESSAGE);
    }
    const row = await tx.event.findUnique({
      where: { id: args.eventId },
      select: { id: true, updatedAt: true },
    });
    if (!row) throw new Error(EVENT_IMAGE_FIELD_CONFLICT_MESSAGE);
    return writeAuditOnSameTx(
      tx,
      {
        appliedField: args.field,
        updatedAt: row.updatedAt,
        entityType: 'event' as const,
        entityId: row.id,
      },
      args.audit
    );
  });
}
