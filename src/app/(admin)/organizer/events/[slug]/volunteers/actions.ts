'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import type { VolunteerSignupStatus } from '@prisma/client';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent } from '@/lib/demo-mode-guard';
import {
  parseVolunteerNeedInput,
  type VolunteerNeedInput,
} from '@/lib/volunteers-core';

const log = createLogger("slug-volunteers-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
}

async function resolveEventBySlug(slug: string) {
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
  return event;
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/volunteers`);
  revalidatePath(`/events/${slug}/volunteers`);
}

export async function createVolunteerNeedAction(
  slug: string,
  eventId: string,
  input: VolunteerNeedInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await assertNotDemoEvent(event.id);

    const parsed = parseVolunteerNeedInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const need = await prisma.volunteerNeed.create({
      data: {
        eventId: event.id,
        title: parsed.value.title,
        description: parsed.value.description,
        slotsNeeded: parsed.value.slotsNeeded,
        location: parsed.value.location,
        startTime: parsed.value.startTime,
        endTime: parsed.value.endTime,
        displayOrder: parsed.value.displayOrder,
        isPublished: parsed.value.isPublished,
      },
      select: { id: true },
    });

    refresh(slug);
    return { success: true, id: need.id };
  } catch (error) {
    log.error('createVolunteerNeedAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create need',
    };
  }
}

export async function updateVolunteerNeedAction(
  slug: string,
  needId: string,
  input: VolunteerNeedInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const existing = await prisma.volunteerNeed.findFirst({
      where: { id: needId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) {
      return { success: false, error: 'Volunteer need not found for this event' };
    }

    const parsed = parseVolunteerNeedInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    await prisma.volunteerNeed.update({
      where: { id: needId },
      data: {
        title: parsed.value.title,
        description: parsed.value.description,
        slotsNeeded: parsed.value.slotsNeeded,
        location: parsed.value.location,
        startTime: parsed.value.startTime,
        endTime: parsed.value.endTime,
        displayOrder: parsed.value.displayOrder,
        isPublished: parsed.value.isPublished,
      },
    });

    refresh(slug);
    return { success: true, id: needId };
  } catch (error) {
    log.error('updateVolunteerNeedAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update need',
    };
  }
}

export async function deleteVolunteerNeedAction(
  slug: string,
  needId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const result = await prisma.volunteerNeed.deleteMany({
      where: { id: needId, eventId: event.id },
    });
    if (result.count === 0) {
      return { success: false, error: 'Volunteer need not found for this event' };
    }

    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteVolunteerNeedAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete need',
    };
  }
}

export async function updateVolunteerSignupStatusAction(
  slug: string,
  signupId: string,
  status: VolunteerSignupStatus
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    if (!['SIGNED_UP', 'CONFIRMED', 'CANCELLED'].includes(status)) {
      return { success: false, error: 'Invalid status' };
    }

    const result = await prisma.volunteerSignup.updateMany({
      where: { id: signupId, eventId: event.id },
      data: { status },
    });
    if (result.count === 0) {
      return { success: false, error: 'Signup not found for this event' };
    }

    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('updateVolunteerSignupStatusAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update signup',
    };
  }
}
