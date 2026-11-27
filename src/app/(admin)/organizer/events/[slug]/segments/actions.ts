/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use server';

import { createLogger } from "@/lib/logger";
import type { Prisma, RegistrationStatus } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { requireEventPermission } from '@/lib/event-permission';
import {
  pushSavedSegmentToCrm,
  type CrmBulkSyncResult,
  type PushSavedSegmentToCrmResult,
} from '@/lib/crm/sync';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import {
  buildSegmentRegistrationWhere,
  clampSegmentMatchPage,
  normalizeSegmentName,
  parseSegmentDefinition,
  SEGMENT_MATCH_PAGE_SIZE,
  segmentMatchPageCount,
  segmentMatchSkip,
} from '@/lib/segments';

const log = createLogger("slug-segments-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  /** Demo preview or a demoMode event rejected the mutation. UI shows the notice. */
  readOnly?: boolean;
  id?: string;
  count?: number;
}

export interface PushSegmentToCrmActionResult {
  success: boolean;
  error?: string;
  readOnly?: boolean;
  segmentId?: string;
  segmentName?: string;
  membershipCount?: number;
  result?: CrmBulkSyncResult;
}

/** One row in the people-query match list (#471). */
export type SegmentMatchRow = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  organization: string | null;
  jobTitle: string | null;
  status: RegistrationStatus;
  ticketTypeId: string | null;
  ticketTypeName: string | null;
  checkInAt: string | null;
  createdAt: string;
};

export type SegmentMatchesResult = {
  success: boolean;
  error?: string;
  readOnly?: boolean;
  count?: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
  rows?: SegmentMatchRow[];
};

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/segments`);
}

/**
 * Next.js uses thrown errors for redirect() / notFound(). A catch that
 * returns error.message turns that into the literal banner text
 * "NEXT_REDIRECT" (#2307). Re-throw those before any application handling.
 */
function segmentActionFailure(
  error: unknown,
  fallback: string,
  logLabel: string
): { success: false; readOnly: true } | { success: false; error: string } {
  unstable_rethrow(error);
  if (error instanceof DemoModeMutationError) {
    return { success: false, readOnly: true };
  }
  log.error(`${logLabel} failed:`, error);
  return {
    success: false,
    error: error instanceof Error ? error.message : fallback,
  };
}

/** Demo preview may read. Admins still pass through requireEventPermission. */
async function authorizeSegmentRead(slug: string): Promise<void> {
  const access = await requireAdminOrDemoEvent(slug);
  if (access.readOnly) return;
  await requireEventPermission('event:manage', { eventSlug: slug });
}

/**
 * Demo preview cannot mutate. Returns the read-only result, or null when
 * the caller should continue with requireEventPermission.
 */
async function demoWriteRejection(
  slug: string
): Promise<{ success: false; readOnly: true } | null> {
  const access = await requireAdminOrDemoEvent(slug);
  if (access.readOnly) return { success: false, readOnly: true };
  return null;
}

export async function createSegmentAction(
  slug: string,
  eventId: string,
  input: { name: string; definition: unknown }
): Promise<ActionResult> {
  try {
    const access = await requireAdminOrDemoEvent(slug);
    if (access.readOnly) return { success: false, readOnly: true };
    const blocked = await demoWriteRejection(slug);
    if (blocked) return blocked;
    const userId = await requireEventPermission('event:manage', { eventId });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await assertNotDemoEvent(event.id);

    const name = normalizeSegmentName(input.name);
    if (!name) {
      return {
        success: false,
        error: 'Segment name is required (max 120 characters)',
      };
    }

    const parsed = parseSegmentDefinition(input.definition);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    const segment = await prisma.savedSegment.create({
      data: {
        eventId: event.id,
        name,
        definition: parsed.value as unknown as Prisma.InputJsonValue,
        createdBy: userId,
      },
      select: { id: true },
    });

    refresh(slug);
    return { success: true, id: segment.id };
  } catch (error) {
    return segmentActionFailure(
      error,
      'Failed to create segment',
      'createSegmentAction'
    );
  }
}

export async function updateSegmentAction(
  slug: string,
  segmentId: string,
  input: { name: string; definition: unknown }
): Promise<ActionResult> {
  try {
    const access = await requireAdminOrDemoEvent(slug);
    if (access.readOnly) return { success: false, readOnly: true };
    const blocked = await demoWriteRejection(slug);
    if (blocked) return blocked;
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const existing = await prisma.savedSegment.findFirst({
      where: { id: segmentId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) {
      return { success: false, error: 'Segment not found for this event' };
    }

    const name = normalizeSegmentName(input.name);
    if (!name) {
      return {
        success: false,
        error: 'Segment name is required (max 120 characters)',
      };
    }

    const parsed = parseSegmentDefinition(input.definition);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    await prisma.savedSegment.update({
      where: { id: segmentId },
      data: {
        name,
        definition: parsed.value as unknown as Prisma.InputJsonValue,
      },
    });

    refresh(slug);
    return { success: true, id: segmentId };
  } catch (error) {
    return segmentActionFailure(
      error,
      'Failed to update segment',
      'updateSegmentAction'
    );
  }
}

export async function deleteSegmentAction(
  slug: string,
  segmentId: string
): Promise<ActionResult> {
  try {
    const access = await requireAdminOrDemoEvent(slug);
    if (access.readOnly) return { success: false, readOnly: true };
    const blocked = await demoWriteRejection(slug);
    if (blocked) return blocked;
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const existing = await prisma.savedSegment.findFirst({
      where: { id: segmentId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) {
      return { success: false, error: 'Segment not found for this event' };
    }

    await prisma.savedSegment.delete({ where: { id: segmentId } });
    refresh(slug);
    return { success: true, id: segmentId };
  } catch (error) {
    return segmentActionFailure(
      error,
      'Failed to delete segment',
      'deleteSegmentAction'
    );
  }
}

/**
 * Preview match count for a definition (saved or unsaved) without writing.
 * Always scopes the count to the event.
 */
export async function previewSegmentCountAction(
  slug: string,
  eventId: string,
  definition: unknown
): Promise<ActionResult> {
  try {
    await requireAdminOrDemoEvent(slug);
    await authorizeSegmentRead(slug);
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const parsed = parseSegmentDefinition(definition);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    const where = buildSegmentRegistrationWhere(event.id, parsed.value);
    const count = await prisma.registration.count({ where });
    return { success: true, count };
  } catch (error) {
    return segmentActionFailure(
      error,
      'Failed to preview segment count',
      'previewSegmentCountAction'
    );
  }
}

/**
 * #476: Push a SavedSegment's current membership to the configured CRM
 * (Monday first). Membership is compiled at push time; CrmSync rows record
 * per-registration outcome. Provider unconfigured → clear error, not a 500.
 */
export async function pushSegmentToCrmAction(
  slug: string,
  segmentId: string,
  options: { provider?: string } = {},
): Promise<PushSegmentToCrmActionResult> {
  try {
    const access = await requireAdminOrDemoEvent(slug);
    if (access.readOnly) return { success: false, readOnly: true };
    const blocked = await demoWriteRejection(slug);
    if (blocked) return blocked;
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) {
      return { success: false, error: 'Event not found' };
    }
    await assertNotDemoEvent(event.id);

    const outcome: PushSavedSegmentToCrmResult = await pushSavedSegmentToCrm(
      event.slug,
      segmentId,
      { provider: options.provider },
    );

    if (outcome.success) {
      revalidatePath(`/organizer/events/${slug}/segments`);
      revalidatePath(`/organizer/events/${slug}/integrations`);
    }

    return {
      success: outcome.success,
      error: outcome.error,
      segmentId: outcome.segmentId,
      segmentName: outcome.segmentName,
      membershipCount: outcome.membershipCount,
      result: outcome.result,
    };
  } catch (error) {
    return segmentActionFailure(
      error,
      'Failed to push segment to CRM',
      'pushSegmentToCrmAction'
    );
  }
}

/**
 * #471 people-query: server-side paginated list of registrations matching a
 * (saved or unsaved) filter definition. Uses compileSegmentFilter via
 * buildSegmentRegistrationWhere — never loads the full table client-side.
 * Always event-scoped; requires organizer/admin.
 */
export async function querySegmentMatchesAction(
  slug: string,
  eventId: string,
  definition: unknown,
  page: number = 1
): Promise<SegmentMatchesResult> {
  try {
    await requireAdminOrDemoEvent(slug);
    await authorizeSegmentRead(slug);
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const parsed = parseSegmentDefinition(definition);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    const where = buildSegmentRegistrationWhere(event.id, parsed.value);
    const pageSize = SEGMENT_MATCH_PAGE_SIZE;
    const total = await prisma.registration.count({ where });
    const safePage = clampSegmentMatchPage(page, total, pageSize);
    const totalPages = segmentMatchPageCount(total, pageSize);
    const skip = segmentMatchSkip(safePage, pageSize);

    const rows =
      total === 0
        ? []
        : await prisma.registration.findMany({
            where,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            skip,
            take: pageSize,
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              organization: true,
              jobTitle: true,
              status: true,
              ticketTypeId: true,
              checkInAt: true,
              createdAt: true,
              ticketType: { select: { name: true } },
            },
          });

    return {
      success: true,
      count: total,
      page: safePage,
      pageSize,
      totalPages,
      rows: rows.map((r) => ({
        id: r.id,
        email: r.email,
        firstName: r.firstName,
        lastName: r.lastName,
        organization: r.organization,
        jobTitle: r.jobTitle,
        status: r.status,
        ticketTypeId: r.ticketTypeId,
        ticketTypeName: r.ticketType?.name ?? null,
        checkInAt: r.checkInAt ? r.checkInAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  } catch (error) {
    return segmentActionFailure(
      error,
      'Failed to load matching registrations',
      'querySegmentMatchesAction'
    );
  }
}
