'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent } from '@/lib/demo-mode-guard';
import {
  parseOffsiteEventInput,
  type OffsiteEventFormInput,
} from '@/lib/offsite-events-core';
import {
  createOffsiteEvent,
  deleteOffsiteEvent,
  updateOffsiteEvent,
} from '@/lib/offsite-events';

const log = createLogger("slug-offsite-events-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/offsite-events`);
  revalidatePath(`/events/${slug}/offsite`);
  revalidatePath(`/events/${slug}`);
}

export async function createOffsiteEventAction(
  slug: string,
  eventId: string,
  input: OffsiteEventFormInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await assertNotDemoEvent(event.id);

    const parsed = parseOffsiteEventInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const created = await createOffsiteEvent(event.id, parsed.value);
    refresh(slug);
    return { success: true, id: created.id };
  } catch (error) {
    log.error('createOffsiteEventAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to create offsite event',
    };
  }
}

export async function updateOffsiteEventAction(
  slug: string,
  offsiteId: string,
  input: OffsiteEventFormInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const parsed = parseOffsiteEventInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    await updateOffsiteEvent(event.id, offsiteId, parsed.value);
    refresh(slug);
    revalidatePath(`/events/${slug}/offsite/${offsiteId}`);
    return { success: true, id: offsiteId };
  } catch (error) {
    log.error('updateOffsiteEventAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to update offsite event',
    };
  }
}

export async function deleteOffsiteEventAction(
  slug: string,
  offsiteId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    await deleteOffsiteEvent(event.id, offsiteId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteOffsiteEventAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to delete offsite event',
    };
  }
}
