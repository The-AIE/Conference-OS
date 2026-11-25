'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import {
  buildBeehiivRecapExport,
  normalizeOrganizerRecapEdit,
} from '@/lib/session-recap';
import { generateSessionRecapDraft } from '@/lib/session-recap-generate';
import { beehiivRecapExportFilename } from '@/lib/esp/recap-export';

function revalidateRecapSurfaces(eventSlug: string) {
  revalidatePath(`/organizer/events/${eventSlug}/recap`);
  revalidatePath(`/events/${eventSlug}/recap`);
}

async function loadOwnedEvent(eventSlug: string) {
  await requireEventPermission('event:manage', { eventSlug });
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) throw new Error('Event not found');
  return event;
}

export type GenerateRecapsResult = {
  generated: number;
  skipped: number;
  errors: string[];
  warnings: string[];
};

/**
 * Generate AI recap + newsletter drafts for published sessions.
 * Never sets recapPublished — organizer must publish explicitly.
 */
export async function generateSessionRecaps(
  eventSlug: string,
  sessionIds?: string[]
): Promise<GenerateRecapsResult> {
  await requireEventPermission('event:manage', { eventSlug });
  const event = await loadOwnedEvent(eventSlug);

  const sessions = await prisma.session.findMany({
    where: {
      eventId: event.id,
      isPublished: true,
      ...(sessionIds?.length ? { id: { in: sessionIds } } : {}),
    },
    select: {
      id: true,
      title: true,
      description: true,
      speakerName: true,
      speakerTitle: true,
      speakerCompany: true,
      sessionType: true,
      recordingUrl: true,
      reviews: {
        where: { status: 'APPROVED' },
        select: { rating: true, comment: true, isHighlighted: true },
        take: 5,
        orderBy: { createdAt: 'desc' },
      },
    },
    orderBy: { startTime: 'asc' },
  });

  let generated = 0;
  let skipped = 0;
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const session of sessions) {
    // Prefer sessions with some source material; skip pure empty shells.
    const hasMaterial =
      Boolean(session.description?.trim()) ||
      Boolean(session.recordingUrl) ||
      session.reviews.length > 0;
    if (!hasMaterial) {
      skipped++;
      errors.push(
        `Session ${session.title}: no description, recording, or reviews to ground a recap`
      );
      continue;
    }

    const result = await generateSessionRecapDraft({
      eventName: event.name,
      title: session.title,
      description: session.description,
      speakerName: session.speakerName,
      speakerTitle: session.speakerTitle,
      speakerCompany: session.speakerCompany,
      sessionType: session.sessionType,
      recordingUrl: session.recordingUrl,
      reviews: session.reviews,
    });

    if (!result.ok) {
      skipped++;
      errors.push(`Session ${session.title}: ${result.error}`);
      continue;
    }

    if (result.recap.violations.length > 0) {
      warnings.push(
        `Session ${session.title}: voice flags — ${result.recap.violations
          .map((v) => v.match)
          .join(', ')} (draft saved; please edit before publish)`
      );
    }

    await prisma.session.update({
      where: { id: session.id },
      data: {
        recapSummary: result.recap.recapSummary,
        newsletterSummary: result.recap.newsletterSummary,
        recapAiGeneratedAt: new Date(),
        // Explicitly never auto-publish
        // recapPublished left unchanged
      },
    });
    generated++;
  }

  revalidateRecapSurfaces(event.slug);
  return { generated, skipped, errors, warnings };
}

export type UpdateSessionRecapInput = {
  recapSummary?: string | null;
  newsletterSummary?: string | null;
  recapPublished?: boolean;
};

/**
 * Organizer edit / publish gate for a single session recap.
 */
export async function updateSessionRecap(
  eventSlug: string,
  sessionId: string,
  input: UpdateSessionRecapInput
): Promise<{ success: true; violations: string[] }> {
  await requireEventPermission('event:manage', { eventSlug });
  const event = await loadOwnedEvent(eventSlug);

  const session = await prisma.session.findFirst({
    where: { id: sessionId, eventId: event.id },
    select: { id: true },
  });
  if (!session) throw new Error('Session not found for this event');

  const normalized = normalizeOrganizerRecapEdit({
    recapSummary: input.recapSummary,
    newsletterSummary: input.newsletterSummary,
  });

  const data: {
    recapSummary?: string | null;
    newsletterSummary?: string | null;
    recapPublished?: boolean;
  } = {};

  if (input.recapSummary !== undefined) {
    data.recapSummary = normalized.recapSummary ?? null;
  }
  if (input.newsletterSummary !== undefined) {
    data.newsletterSummary = normalized.newsletterSummary ?? null;
  }
  if (input.recapPublished !== undefined) {
    data.recapPublished = Boolean(input.recapPublished);
  }

  // Refuse publish when both bodies are empty.
  if (data.recapPublished === true) {
    const current = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { recapSummary: true, newsletterSummary: true },
    });
    const summary =
      data.recapSummary !== undefined
        ? data.recapSummary
        : current?.recapSummary;
    const newsletter =
      data.newsletterSummary !== undefined
        ? data.newsletterSummary
        : current?.newsletterSummary;
    if (!summary?.trim() && !newsletter?.trim()) {
      throw new Error('Cannot publish an empty recap — add text first');
    }
  }

  await prisma.session.update({
    where: { id: sessionId },
    data,
  });

  revalidateRecapSurfaces(event.slug);
  return {
    success: true,
    violations: normalized.violations.map((v) => v.match),
  };
}

/**
 * Return Beehiiv-pasteable markdown for published session summaries
 * (or drafts when includeDrafts is true).
 */
export async function exportRecapsForBeehiiv(
  eventSlug: string,
  options?: { includeDrafts?: boolean }
): Promise<{ filename: string; markdown: string }> {
  await requireEventPermission('event:manage', { eventSlug });
  const event = await loadOwnedEvent(eventSlug);

  const sessions = await prisma.session.findMany({
    where: { eventId: event.id, isPublished: true },
    select: {
      title: true,
      speakerName: true,
      recapSummary: true,
      newsletterSummary: true,
      recapPublished: true,
    },
    orderBy: { startTime: 'asc' },
  });

  const markdown = buildBeehiivRecapExport({
    eventName: event.name,
    eventSlug: event.slug,
    sessions,
    includeDrafts: options?.includeDrafts === true,
  });

  return {
    filename: beehiivRecapExportFilename(event.slug),
    markdown,
  };
}
