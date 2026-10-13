'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #832: navigation editor mutations. Shared by both the site-level
 * (`/organizer/admin/navigation`) and event-level
 * (`/organizer/events/[slug]/navigation`) editor pages — the CRUD shape is
 * identical, only `scope`/`eventId` differ, so one action set serves both
 * rather than forking the logic per surface.
 *
 * Auth: `requireAdmin()`, matching every other organizer mutation in this
 * codebase (e.g. `tickets/actions.ts`'s `createTicketType`) — there is no
 * finer-grained per-event admin permission today, so gating every mutation
 * here on the same global admin role is consistent, not a new gap.
 *
 * Update is intentionally narrower than create: `scope`, `placement`,
 * `eventId`, and `parentId` are all immutable once a row exists — only
 * `label`/`href`/`external`/`visible` can change. Re-parenting isn't
 * offered by the shipped editor UI (see `nav-item-editor.tsx`'s own
 * comment on why), and two rounds of cross-vendor review on #832 PR #990
 * found real ways a direct action call could otherwise abuse a mutable
 * parentId/scope/eventId on update (moving a row into a different
 * section outright; reparenting into a slot with a colliding sibling
 * `order`) — closing the door entirely, rather than re-validating every
 * such move, is the simpler and more clearly correct fix.
 */

import { revalidatePath } from 'next/cache';
import type { NavPlacement, NavScope, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { validateNavHref } from '@/lib/nav-href-validate';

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
    // Header nav is fetched client-side (Cache-Control on the API route,
    // not Next's Data Cache) so revalidatePath doesn't reach it — the
    // existing 60s HTTP cache is the accepted staleness window, unchanged
    // by #832. The footer IS an ISR page (`export const revalidate = 60`
    // in page.tsx); force it fresh immediately after an edit.
    // #2282: the All Things AI site footer is also rendered by the public
    // layout and by every event layout, so both layouts refresh.
    revalidatePath('/');
    revalidatePath('/', 'layout');
    revalidatePath('/events/[eventSlug]', 'layout');
    revalidatePath('/organizer/admin/navigation');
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

const MAX_LABEL_LENGTH = 60;
/**
 * Prisma's own mapped error code for a transaction write-conflict/
 * serialization failure (thrown by Prisma Client itself, not the raw
 * driver) — `P2034`, not the underlying Postgres SQLSTATE `40001` a round
 * 2 review round found this originally checking for instead, which the
 * installed Prisma 7.9.1 never actually surfaces to application code.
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

  // Validated against the row's REAL scope + the slug just re-derived from
  // the database — not whatever the caller claimed (#832 PR #990 round 2
  // finding: validating against a caller-claimed scope could let an
  // invalid-for-its-actual-scope href get saved into an EVENT row).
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
  // #1983: the parent-site bar belongs to the whole site, never one event.
  if (input.placement === 'PARENT_BAR' && input.scope !== 'SITE') {
    return { ok: false, error: 'Parent site bar links are site-wide only.' };
  }
  // #2282: FOOTER is valid for SITE (All Things AI columns) and EVENT
  // (per-event columns). Depth stays one group level, enforced below.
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

  // Depth cap (#832 guardrail: "cap depth at one group level"). A parent
  // must be an actual group placeholder (href === '#', matching the
  // editor's own "Nest under" filter — a round 2 finding was that the
  // server didn't enforce this, only the UI did), top-level itself, and
  // in the same section.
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

  // max(order)+1, not a sibling COUNT — a prior delete can leave a gap
  // (e.g. [0,1,2] minus the middle row is [0,2]), and COUNT would hand out
  // order 1, colliding with the surviving row and making the up/down swap
  // a same-value no-op (#832 PR #990 round 1 finding).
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
 * #1223: first save from code-derived event header defaults. When the
 * organizer has never written EVENT HEADER rows for this event, the editor
 * shows a seeded preview of `publicEventNav()`. Any first mutation must
 * persist the *entire* working set — not just the one row the organizer
 * touched — so the public override (null → use code defaults) never flips
 * to a one-item DB override that silently drops the rest.
 *
 * Refuses if any EVENT HEADER rows already exist (another tab or a race
 * already materialised the set); the client should refresh and retry with
 * the normal single-row mutations.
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

        // Validate every item fully before any tx.navItem.create() call. A
        // Prisma interactive transaction only rolls back on throw — an
        // early `return { ok: false }` after some creates already ran would
        // commit a partial header and permanently block retries behind the
        // existingCount guard above (#1237, found by CodeRabbit on #1236).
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
        // Read AND write inside the same transaction — two concurrent
        // opposite-direction moves reading stale sibling data before
        // either had committed could otherwise leave duplicate `order`
        // values (#832 PR #990 round 2 finding).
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
 * #1232: first save from code-derived event footer defaults. When the
 * organizer has never written EVENT FOOTER rows for this event, the editor
 * shows a seeded preview of `defaultEventFooterNav()`. Any first mutation
 * must persist the *entire* working set — not just the one row the organizer
 * touched — so the public override (null → use code defaults) never flips
 * to a one-item DB override that silently drops the rest.
 *
 * Refuses if any EVENT FOOTER rows already exist (another tab or a race
 * already materialised the set); the client should refresh and retry with
 * the normal single-row mutations.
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
 * Writes a full footer column set. Callers have already confirmed the
 * scope's event (when EVENT) and that the payload's parent links are
 * well-formed. Validates every item before the first create so a later
 * failure cannot commit a partial footer (CodeRabbit finding on #1236).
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
  const topsByTempId = new Map(tops.map((item) => [item.tempId, item]));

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
      input.scope,
      item.href.trim(),
      item.external,
      input.eventSlug ?? undefined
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
      input.scope,
      item.href.trim(),
      item.external,
      input.eventSlug ?? undefined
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
 * #2282: first save of the All Things AI site footer columns. Same
 * full-list contract as `materializeEventFooterNav`, with no event id.
 * Refuses when any SITE FOOTER rows already exist.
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
