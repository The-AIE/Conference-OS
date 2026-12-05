'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Share site-level and event-level navigation mutations behind requireAdmin, and allow existing
 * rows to change only display fields. Keep scope, placement, event, and parent immutable so direct
 * action calls cannot move a row across sections or create colliding sibling order values.
 */

import { revalidatePath } from 'next/cache';
import type { NavPlacement, NavScope, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { validateNavHref } from '@/lib/nav-href-validate';
import {
  NAV_LABEL_MAX_LENGTH,
  commitSiteFooterReplacement,
  parseSiteFooterReplacement,
  revalidateSiteFooterPaths,
  validateFooterMaterializeItems,
} from '@/lib/site-footer-write';

export interface NavItemActionResult {
  ok: boolean;
  error?: string;
}

interface RevalidateTarget {
  scope: NavScope;
  eventSlug?: string | null;
}

async function revalidateFor({ scope, eventSlug }: RevalidateTarget) {
  if (scope === 'SITE') {
    // Revalidate public footer layouts immediately after edits. Header navigation retains its accepted
    // 60-second client HTTP cache window.
    revalidateSiteFooterPaths();
    return;
  }
  if (eventSlug) {
    revalidatePath(`/events/${eventSlug}`);
    revalidatePath(`/organizer/events/${eventSlug}/navigation`);
  }
}

export interface UpsertNavItemInput {
  /** Present = update that row. Absent = create a new one. */
  id?: string;
  scope: NavScope;
  placement: NavPlacement;
  /** Required (and only meaningful) when scope === 'EVENT'. Ignored on update. */
  eventId?: string | null;
  /** Null = top-level. Non-null = nested one level under that top-level
   * row. Ignored on update — parentId is immutable once a row exists. */
  parentId?: string | null;
  label: string;
  href: string;
  external: boolean;
  visible: boolean;
}

const MAX_LABEL_LENGTH = NAV_LABEL_MAX_LENGTH;
/**
 * Retry Prisma transaction conflicts on P2034, the mapped client error, rather than the underlying
 * PostgreSQL 40001 code.
 */
const SERIALIZATION_FAILURE_CODE = 'P2034';
const RECORD_NOT_FOUND_CODE = 'P2025';

function hasPrismaErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function isSerializationFailure(error: unknown): boolean {
  return hasPrismaErrorCode(error, SERIALIZATION_FAILURE_CODE);
}

type TxResult =
  | { ok: true; scope: NavScope; eventSlug: string | null }
  | { ok: false; error: string };

export async function upsertNavItem(
  input: UpsertNavItemInput
): Promise<NavItemActionResult> {
  await requireAdmin();

  const label = input.label.trim();
  if (label.length === 0) {
    return { ok: false, error: 'Label is required.' };
  }
  if (label.length > MAX_LABEL_LENGTH) {
    return { ok: false, error: `Label must be ${MAX_LABEL_LENGTH} characters or fewer.` };
  }
  const href = input.href.trim();

  try {
    const result = await prisma.$transaction(
      async (tx): Promise<TxResult> => {
        if (input.id) {
          return updateExisting(tx, input.id, { label, href, external: input.external, visible: input.visible });
        }
        return createNew(tx, input, { label, href });
      },
      { isolationLevel: 'Serializable' }
    );
    if (result.ok) {
      await revalidateFor({ scope: result.scope, eventSlug: result.eventSlug });
      return { ok: true };
    }
    return result;
  } catch (error) {
    if (isSerializationFailure(error)) {
      return {
        ok: false,
        error: 'Someone else just changed this navigation — please retry.',
      };
    }
    throw error;
  }
}

/** Prisma's interactive-transaction client — same shape as `prisma` itself. */
type TxClient = Prisma.TransactionClient;

async function resolveEventSlug(
  tx: TxClient,
  scope: NavScope,
  eventId: string | null
): Promise<string | null> {
  if (scope !== 'EVENT' || !eventId) return null;
  const event = await tx.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });
  return event?.slug ?? null;
}

async function updateExisting(
  tx: TxClient,
  id: string,
  fields: { label: string; href: string; external: boolean; visible: boolean }
): Promise<TxResult> {
  const existing = await tx.navItem.findUnique({
    where: { id },
    select: { scope: true, placement: true, eventId: true, href: true },
  });
  if (!existing) {
    return { ok: false, error: 'Item not found.' };
  }

  // A row's structural kind is immutable. Converting a plain link to `#`
  // makes it a dead group, while converting a group to a link can strand its
  // children. The editor never offers either transition; enforce that rule
  // on the server action too.
  if ((existing.href === '#') !== (fields.href === '#')) {
    return { ok: false, error: 'A link cannot be converted to or from a group.' };
  }

  const eventSlug = await resolveEventSlug(tx, existing.scope, existing.eventId);

  // Validate an updated link against the row's database-derived scope and event slug, never
  // caller-supplied ownership fields.
  const hrefCheck = validateNavHref(
    existing.scope,
    fields.href,
    fields.external,
    eventSlug ?? undefined
  );
  if (!hrefCheck.ok) {
    return { ok: false, error: hrefCheck.reason };
  }

  // scope/placement/eventId/parentId are all deliberately absent from
  // `data` below — see the file header for why update never touches them.
  await tx.navItem.update({
    where: { id },
    data: {
      label: fields.label,
      href: fields.href,
      external: fields.external,
      visible: fields.visible,
    },
  });

  return { ok: true, scope: existing.scope, eventSlug };
}

async function createNew(
  tx: TxClient,
  input: UpsertNavItemInput,
  fields: { label: string; href: string }
): Promise<TxResult> {
  if (input.scope === 'EVENT' && !input.eventId) {
    return { ok: false, error: 'Missing event context.' };
  }
  // The parent-site bar belongs to the whole site, never to one event.
  if (input.placement === 'PARENT_BAR' && input.scope !== 'SITE') {
    return { ok: false, error: 'Parent site bar links are site-wide only.' };
  }
  // Allow footer rows at site or event scope and enforce a single group level.
  const eventId = input.scope === 'EVENT' ? input.eventId ?? null : null;
  const eventSlug = await resolveEventSlug(tx, input.scope, eventId);
  if (input.scope === 'EVENT' && !eventSlug) {
    return { ok: false, error: 'Event not found.' };
  }

  const hrefCheck = validateNavHref(
    input.scope,
    fields.href,
    input.external,
    eventSlug ?? undefined
  );
  if (!hrefCheck.ok) {
    return { ok: false, error: hrefCheck.reason };
  }

  const parentId = input.parentId ?? null;

  if (parentId && fields.href === '#') {
    return { ok: false, error: 'Groups can only be top-level.' };
  }

  // Cap navigation depth at one group level. A parent must be a top-level group placeholder in the
  // same section.
  if (parentId) {
    const parent = await tx.navItem.findUnique({
      where: { id: parentId },
      select: { parentId: true, scope: true, placement: true, eventId: true, href: true },
    });
    if (!parent) {
      return { ok: false, error: 'Parent group not found.' };
    }
    if (parent.href !== '#') {
      return { ok: false, error: 'Only a group can hold nested links.' };
    }
    if (parent.parentId !== null) {
      return { ok: false, error: 'Groups can only be one level deep.' };
    }
    if (
      parent.scope !== input.scope ||
      parent.placement !== input.placement ||
      parent.eventId !== eventId
    ) {
      return { ok: false, error: 'A group and its links must be in the same section.' };
    }
  }

  // Append at max(order) + 1 rather than the sibling count because deleted rows can leave gaps that
  // would otherwise cause order collisions.
  const maxOrderRow = await tx.navItem.findFirst({
    where: { scope: input.scope, placement: input.placement, eventId, parentId },
    orderBy: { order: 'desc' },
    select: { order: true },
  });
  await tx.navItem.create({
    data: {
      scope: input.scope,
      placement: input.placement,
      eventId,
      parentId,
      label: fields.label,
      href: fields.href,
      external: input.external,
      visible: input.visible,
      order: (maxOrderRow?.order ?? -1) + 1,
    },
  });

  return { ok: true, scope: input.scope, eventSlug };
}

export async function deleteNavItem(
  id: string
): Promise<NavItemActionResult> {
  await requireAdmin();
  try {
    const result = await prisma.$transaction(
      async (tx): Promise<TxResult> => {
        const item = await tx.navItem.findUnique({
          where: { id },
          select: { scope: true, eventId: true },
        });
        if (!item) {
          return { ok: false, error: 'Item not found.' };
        }

        const eventSlug = await resolveEventSlug(tx, item.scope, item.eventId);
        // Cascades to children via the schema's parentId FK (onDelete: Cascade).
        await tx.navItem.delete({ where: { id } });
        return { ok: true, scope: item.scope, eventSlug };
      },
      { isolationLevel: 'Serializable' }
    );
    if (result.ok) {
      await revalidateFor({ scope: result.scope, eventSlug: result.eventSlug });
      return { ok: true };
    }
    return result;
  } catch (error) {
    if (hasPrismaErrorCode(error, RECORD_NOT_FOUND_CODE)) {
      return { ok: false, error: 'Item not found.' };
    }
    if (isSerializationFailure(error)) {
      return {
        ok: false,
        error: 'Someone else just changed this navigation — please retry.',
      };
    }
    throw error;
  }
}

/**
 * On the first event-header edit, persist the complete code-derived publicEventNav set so a null
 * fallback cannot become a one-item override. Refuse when another writer already materialized rows
 * and require the client to refresh.
 */
export interface MaterializeEventHeaderNavItem {
  /** Client-side temp id (including `seed:…` ids from the preview). */
  tempId: string;
  /** Parent's temp id, or null for top-level. */
  parentTempId: string | null;
  label: string;
  href: string;
  external: boolean;
  visible: boolean;
  order: number;
}

export async function materializeEventHeaderNav(input: {
  eventId: string;
  items: MaterializeEventHeaderNavItem[];
}): Promise<NavItemActionResult> {
  await requireAdmin();

  if (!input.eventId) {
    return { ok: false, error: 'Missing event context.' };
  }
  if (input.items.length === 0) {
    return {
      ok: false,
      error: 'Nothing to save — add at least one link before saving defaults.',
    };
  }

  // Validate client-side parent links before opening a transaction.
  const tempIds = new Set(input.items.map((item) => item.tempId));
  if (tempIds.size !== input.items.length) {
    return { ok: false, error: 'Duplicate temporary ids in the save payload.' };
  }
  for (const item of input.items) {
    if (item.parentTempId !== null && !tempIds.has(item.parentTempId)) {
      return { ok: false, error: 'A nested link points at a missing parent.' };
    }
    if (item.parentTempId !== null && item.href.trim() === '#') {
      return { ok: false, error: 'Groups can only be top-level.' };
    }
  }

  try {
    const result = await prisma.$transaction(
      async (tx): Promise<TxResult> => {
        const event = await tx.event.findUnique({
          where: { id: input.eventId },
          select: { slug: true },
        });
        if (!event) {
          return { ok: false, error: 'Event not found.' };
        }

        const existingCount = await tx.navItem.count({
          where: {
            scope: 'EVENT',
            placement: 'HEADER',
            eventId: input.eventId,
          },
        });
        if (existingCount > 0) {
          return {
            ok: false,
            error:
              'Navigation was already saved — refresh the page and try again.',
          };
        }

        // Parents first so children can resolve real parentIds.
        const tops = input.items
          .filter((item) => item.parentTempId === null)
          .slice()
          .sort((a, b) => a.order - b.order);
        const children = input.items
          .filter((item) => item.parentTempId !== null)
          .slice()
          .sort((a, b) => a.order - b.order);
        const topsByTempId = new Map(tops.map((item) => [item.tempId, item]));

        // Validate the complete navigation payload before the first create because an early return from a
        // Prisma interactive transaction would commit earlier writes rather than roll them back.
        for (const item of tops) {
          const label = item.label.trim();
          if (label.length === 0) {
            return { ok: false, error: 'Label is required.' };
          }
          if (label.length > MAX_LABEL_LENGTH) {
            return {
              ok: false,
              error: `Label must be ${MAX_LABEL_LENGTH} characters or fewer.`,
            };
          }
          const hrefCheck = validateNavHref(
            'EVENT',
            item.href.trim(),
            item.external,
            event.slug
          );
          if (!hrefCheck.ok) {
            return { ok: false, error: hrefCheck.reason };
          }
        }
        for (const item of children) {
          const label = item.label.trim();
          if (label.length === 0) {
            return { ok: false, error: 'Label is required.' };
          }
          if (label.length > MAX_LABEL_LENGTH) {
            return {
              ok: false,
              error: `Label must be ${MAX_LABEL_LENGTH} characters or fewer.`,
            };
          }
          const hrefCheck = validateNavHref(
            'EVENT',
            item.href.trim(),
            item.external,
            event.slug
          );
          if (!hrefCheck.ok) {
            return { ok: false, error: hrefCheck.reason };
          }
          const parentItem = topsByTempId.get(item.parentTempId!);
          if (!parentItem) {
            return { ok: false, error: 'A nested link points at a missing parent.' };
          }
          if (parentItem.href.trim() !== '#') {
            return { ok: false, error: 'Only a group can hold nested links.' };
          }
        }

        // Every item validated with zero writes so far — now create for real.
        const realIdByTemp = new Map<string, string>();
        for (const item of tops) {
          const href = item.href.trim();
          const created = await tx.navItem.create({
            data: {
              scope: 'EVENT',
              placement: 'HEADER',
              eventId: input.eventId,
              parentId: null,
              label: item.label.trim(),
              href,
              external: href === '#' ? false : item.external,
              visible: item.visible,
              order: item.order,
            },
            select: { id: true },
          });
          realIdByTemp.set(item.tempId, created.id);
        }
        for (const item of children) {
          const parentRealId = realIdByTemp.get(item.parentTempId!);
          if (!parentRealId) {
            return { ok: false, error: 'A nested link points at a missing parent.' };
          }
          await tx.navItem.create({
            data: {
              scope: 'EVENT',
              placement: 'HEADER',
              eventId: input.eventId,
              parentId: parentRealId,
              label: item.label.trim(),
              href: item.href.trim(),
              external: item.external,
              visible: item.visible,
              order: item.order,
            },
          });
        }

        return { ok: true, scope: 'EVENT', eventSlug: event.slug };
      },
      { isolationLevel: 'Serializable' }
    );

    if (result.ok) {
      await revalidateFor({ scope: result.scope, eventSlug: result.eventSlug });
      return { ok: true };
    }
    return result;
  } catch (error) {
    if (isSerializationFailure(error)) {
      return {
        ok: false,
        error: 'Someone else just changed this navigation — please retry.',
      };
    }
    throw error;
  }
}

export async function moveNavItem(
  id: string,
  direction: 'up' | 'down'
): Promise<NavItemActionResult> {
  await requireAdmin();

  try {
    const result = await prisma.$transaction(
      async (tx): Promise<TxResult> => {
        // Read and reorder navigation siblings in the same transaction so concurrent opposite moves cannot
        // create duplicate order values.
        const item = await tx.navItem.findUnique({ where: { id } });
        if (!item) {
          return { ok: false, error: 'Item not found.' };
        }

        const siblings = await tx.navItem.findMany({
          where: {
            scope: item.scope,
            placement: item.placement,
            eventId: item.eventId,
            parentId: item.parentId,
          },
          orderBy: { order: 'asc' },
          select: { id: true, order: true },
        });

        const idx = siblings.findIndex((s) => s.id === id);
        const swapWith = direction === 'up' ? idx - 1 : idx + 1;
        if (idx === -1 || swapWith < 0 || swapWith >= siblings.length) {
          return { ok: false, error: 'Already at the edge.' };
        }

        const a = siblings[idx]!;
        const b = siblings[swapWith]!;
        await tx.navItem.update({ where: { id: a.id }, data: { order: b.order } });
        await tx.navItem.update({ where: { id: b.id }, data: { order: a.order } });

        const eventSlug = await resolveEventSlug(tx, item.scope, item.eventId);
        return { ok: true, scope: item.scope, eventSlug };
      },
      { isolationLevel: 'Serializable' }
    );
    if (result.ok) {
      await revalidateFor({ scope: result.scope, eventSlug: result.eventSlug });
      return { ok: true };
    }
    return result;
  } catch (error) {
    if (hasPrismaErrorCode(error, RECORD_NOT_FOUND_CODE)) {
      return { ok: false, error: 'Item not found.' };
    }
    if (isSerializationFailure(error)) {
      return {
        ok: false,
        error: 'Someone else just reordered this navigation — please retry.',
      };
    }
    throw error;
  }
}

/**
 * Absolute sibling reorder (drag-and-drop). `orderedIds` must be the full
 * sibling set for one parent slot, in the desired order. Rewrites `order`
 * to 0..n-1 inside a Serializable transaction so concurrent moves cannot
 * leave duplicate positions.
 */
export async function reorderNavSiblings(
  orderedIds: string[]
): Promise<NavItemActionResult> {
  await requireAdmin();

  if (orderedIds.length === 0) {
    return { ok: false, error: 'Nothing to reorder.' };
  }
  if (new Set(orderedIds).size !== orderedIds.length) {
    return { ok: false, error: 'Duplicate ids in the reorder payload.' };
  }

  try {
    const result = await prisma.$transaction(
      async (tx): Promise<TxResult> => {
        const items = await tx.navItem.findMany({
          where: { id: { in: orderedIds } },
          select: {
            id: true,
            scope: true,
            placement: true,
            eventId: true,
            parentId: true,
          },
        });
        if (items.length !== orderedIds.length) {
          return { ok: false, error: 'One or more items were not found.' };
        }

        const first = items[0]!;
        const sameSlot = items.every(
          (item) =>
            item.scope === first.scope &&
            item.placement === first.placement &&
            item.eventId === first.eventId &&
            item.parentId === first.parentId
        );
        if (!sameSlot) {
          return {
            ok: false,
            error: 'Reorder is only allowed among siblings in the same section.',
          };
        }

        // Confirm the payload is the full sibling set, not a partial list
        // that would leave unmentioned siblings with colliding orders.
        const siblings = await tx.navItem.findMany({
          where: {
            scope: first.scope,
            placement: first.placement,
            eventId: first.eventId,
            parentId: first.parentId,
          },
          select: { id: true },
        });
        if (siblings.length !== orderedIds.length) {
          return {
            ok: false,
            error: 'Reorder payload must include every sibling in the section.',
          };
        }
        const siblingIds = new Set(siblings.map((s) => s.id));
        if (!orderedIds.every((id) => siblingIds.has(id))) {
          return {
            ok: false,
            error: 'Reorder payload must include every sibling in the section.',
          };
        }

        for (let i = 0; i < orderedIds.length; i += 1) {
          await tx.navItem.update({
            where: { id: orderedIds[i]! },
            data: { order: i },
          });
        }

        const eventSlug = await resolveEventSlug(tx, first.scope, first.eventId);
        return { ok: true, scope: first.scope, eventSlug };
      },
      { isolationLevel: 'Serializable' }
    );

    if (result.ok) {
      await revalidateFor({ scope: result.scope, eventSlug: result.eventSlug });
      return { ok: true };
    }
    return result;
  } catch (error) {
    if (hasPrismaErrorCode(error, RECORD_NOT_FOUND_CODE)) {
      return { ok: false, error: 'Item not found.' };
    }
    if (isSerializationFailure(error)) {
      return {
        ok: false,
        error: 'Someone else just reordered this navigation — please retry.',
      };
    }
    throw error;
  }
}

/**
 * On the first event-footer edit, persist the complete defaultEventFooterNav set so a null fallback
 * cannot become a one-item override. Refuse when another writer already materialized rows and
 * require the client to refresh.
 */
export interface MaterializeEventFooterNavItem {
  /** Client-side temp id (including `seed:…` ids from the preview). */
  tempId: string;
  /** Parent's temp id, or null for top-level columns. */
  parentTempId: string | null;
  label: string;
  href: string;
  external: boolean;
  visible: boolean;
  order: number;
}

/** Shape checks shared by the event and site footer first-save actions. */
function rejectFooterMaterializeShape(
  items: MaterializeEventFooterNavItem[]
): NavItemActionResult | null {
  if (items.length === 0) {
    return {
      ok: false,
      error: 'Nothing to save — add at least one link before saving defaults.',
    };
  }
  const tempIds = new Set(items.map((item) => item.tempId));
  if (tempIds.size !== items.length) {
    return { ok: false, error: 'Duplicate temporary ids in the save payload.' };
  }
  for (const item of items) {
    if (item.parentTempId !== null && !tempIds.has(item.parentTempId)) {
      return { ok: false, error: 'A nested link points at a missing parent.' };
    }
    if (item.parentTempId !== null && item.href.trim() === '#') {
      return { ok: false, error: 'Groups can only be top-level.' };
    }
  }
  return null;
}

/**
 * Write the complete footer column set only after validating every item and its parent structure,
 * preventing partial commits.
 */
async function persistFooterMaterialization(
  tx: TxClient,
  input: {
    scope: 'SITE' | 'EVENT';
    eventId: string | null;
    eventSlug: string | null;
    items: MaterializeEventFooterNavItem[];
  }
): Promise<TxResult> {
  const existingCount = await tx.navItem.count({
    where: {
      scope: input.scope,
      placement: 'FOOTER',
      eventId: input.scope === 'EVENT' ? input.eventId : null,
    },
  });
  if (existingCount > 0) {
    return {
      ok: false,
      error: 'Footer was already saved — refresh the page and try again.',
    };
  }

  const tops = input.items
    .filter((item) => item.parentTempId === null)
    .slice()
    .sort((a, b) => a.order - b.order);
  const children = input.items
    .filter((item) => item.parentTempId !== null)
    .slice()
    .sort((a, b) => a.order - b.order);
  const checked = validateFooterMaterializeItems(
    input.scope,
    input.eventSlug,
    input.items
  );
  if (!checked.ok) return checked;

  const realIdByTemp = new Map<string, string>();
  for (const item of tops) {
    const href = item.href.trim();
    const created = await tx.navItem.create({
      data: {
        scope: input.scope,
        placement: 'FOOTER',
        eventId: input.eventId,
        parentId: null,
        label: item.label.trim(),
        href,
        external: href === '#' ? false : item.external,
        visible: item.visible,
        order: item.order,
      },
      select: { id: true },
    });
    realIdByTemp.set(item.tempId, created.id);
  }
  for (const item of children) {
    const parentRealId = realIdByTemp.get(item.parentTempId!);
    // Returning an error here would commit the columns already created:
    // Prisma interactive transactions commit on a normal return. Throw so
    // the transaction rolls back. The checks above make this unreachable.
    if (!parentRealId) {
      throw new Error('A nested link points at a missing parent.');
    }
    await tx.navItem.create({
      data: {
        scope: input.scope,
        placement: 'FOOTER',
        eventId: input.eventId,
        parentId: parentRealId,
        label: item.label.trim(),
        href: item.href.trim(),
        external: item.external,
        visible: item.visible,
        order: item.order,
      },
    });
  }

  return { ok: true, scope: input.scope, eventSlug: input.eventSlug };
}

async function commitFooterMaterialization(
  run: (tx: TxClient) => Promise<TxResult>
): Promise<NavItemActionResult> {
  try {
    const result = await prisma.$transaction(run, { isolationLevel: 'Serializable' });
    if (result.ok) {
      await revalidateFor({ scope: result.scope, eventSlug: result.eventSlug });
      return { ok: true };
    }
    return result;
  } catch (error) {
    if (isSerializationFailure(error)) {
      return {
        ok: false,
        error: 'Someone else just changed this navigation — please retry.',
      };
    }
    throw error;
  }
}

export async function materializeEventFooterNav(input: {
  eventId: string;
  items: MaterializeEventFooterNavItem[];
}): Promise<NavItemActionResult> {
  await requireAdmin();

  if (!input.eventId) {
    return { ok: false, error: 'Missing event context.' };
  }
  const shapeError = rejectFooterMaterializeShape(input.items);
  if (shapeError) return shapeError;

  return commitFooterMaterialization(async (tx) => {
    const event = await tx.event.findUnique({
      where: { id: input.eventId },
      select: { slug: true },
    });
    if (!event) {
      return { ok: false, error: 'Event not found.' };
    }
    return persistFooterMaterialization(tx, {
      scope: 'EVENT',
      eventId: input.eventId,
      eventSlug: event.slug,
      items: input.items,
    });
  });
}

/**
 * Create the first saved site-wide footer as a complete list and refuse the operation when site
 * footer rows already exist.
 */
export async function materializeSiteFooterNav(input: {
  items: MaterializeEventFooterNavItem[];
}): Promise<NavItemActionResult> {
  await requireAdmin();
  const shapeError = rejectFooterMaterializeShape(input.items);
  if (shapeError) return shapeError;

  return commitFooterMaterialization((tx) =>
    persistFooterMaterialization(tx, {
      scope: 'SITE',
      eventId: null,
      eventSlug: null,
      items: input.items,
    })
  );
}

/** Replace the complete site-wide footer after authorization and shared link validation. */
export async function replaceSiteFooterNav(
  input: unknown
): Promise<NavItemActionResult> {
  await requireAdmin();
  const parsed = parseSiteFooterReplacement(input);
  if (!parsed.ok) return parsed;
  const result = await commitSiteFooterReplacement(parsed.value);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true };
}
