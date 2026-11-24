'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import type { EventFormat, EventStatus, EventType } from '@prisma/client';
import {
  getSuggestedEventFormat,
  isEventType,
} from '@/lib/event-type';

const log = createLogger("events-new-actions");

interface CreateEventInput {
  name: string;
  slug: string;
  description?: string;
  startDate: Date;
  endDate: Date;
  status: EventStatus;
  eventFormat?: EventFormat;
  eventType?: EventType;
  venueId?: string | null;
  timezone?: string;
}

interface CreateEventResult {
  success: boolean;
  eventId?: string;
  error?: string;
}

const EVENT_FORMATS: EventFormat[] = ['IN_PERSON', 'VIRTUAL', 'HYBRID'];

export async function createEvent(input: CreateEventInput): Promise<CreateEventResult> {
  try {
    // The slug is already on the input. The event does not exist yet, so
    // there is no event id to pass.
    await requireEventPermission('event:manage', { eventSlug: input.slug });

    // Validate input
    if (!input.name || !input.slug) {
      return { success: false, error: 'Name and slug are required' };
    }

    if (input.startDate >= input.endDate) {
      return { success: false, error: 'End date must be after start date' };
    }

    const eventType: EventType = isEventType(input.eventType)
      ? input.eventType
      : 'CONFERENCE';

    const suggestedFormat = getSuggestedEventFormat(eventType);
    const eventFormat =
      input.eventFormat && EVENT_FORMATS.includes(input.eventFormat)
        ? input.eventFormat
        : suggestedFormat ?? 'IN_PERSON';

    const venueId = input.venueId?.trim() || null;
    if (venueId) {
      const venue = await prisma.venue.findUnique({
        where: { id: venueId },
        select: { id: true },
      });
      if (!venue) {
        return { success: false, error: 'Selected venue was not found' };
      }
    }

    // Check if slug is unique
    const existingEvent = await prisma.event.findUnique({
      where: { slug: input.slug },
    });

    if (existingEvent) {
      return { success: false, error: 'An event with this slug already exists' };
    }

    // Create event
    const event = await prisma.event.create({
      data: {
        name: input.name,
        slug: input.slug,
        description: input.description,
        startDate: input.startDate,
        endDate: input.endDate,
        status: input.status,
        eventFormat,
        eventType,
        venueId,
        timezone: input.timezone?.trim() || 'America/New_York',
        scheduleStatus: 'DRAFT',
      },
    });

    return {
      success: true,
      eventId: event.id,
    };
  } catch (error) {
    log.error('Failed to create event:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create event',
    };
  }
}
