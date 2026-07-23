/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use server';

import type { Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent } from '@/lib/demo-mode-guard';
import {
  buildSegmentRegistrationWhere,
  normalizeSegmentName,
  parseSegmentDefinition,
} from '@/lib/segments';

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
  count?: number;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/segments`);
}

export async function createSegmentAction(
  slug: string,
  eventId: string,
  input: { name: string; definition: unknown }
): Promise<ActionResult> {
  try {
    const userId = await requireAdmin();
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
    console.error('createSegmentAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create segment',
    };
  }
}

export async function updateSegmentAction(
  slug: string,
  segmentId: string,
  input: { name: string; definition: unknown }
): Promise<ActionResult> {
  try {
    await requireAdmin();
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
    console.error('updateSegmentAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update segment',
    };
  }
}

export async function deleteSegmentAction(
  slug: string,
  segmentId: string
): Promise<ActionResult> {
  try {
    await requireAdmin();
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
    console.error('deleteSegmentAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete segment',
    };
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
    await requireAdmin();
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
    console.error('previewSegmentCountAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to preview segment count',
    };
  }
}
