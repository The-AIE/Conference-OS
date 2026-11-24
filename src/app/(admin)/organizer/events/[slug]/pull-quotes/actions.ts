'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import type { PullQuoteStatus } from '@prisma/client';
import { z } from 'zod';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import {
  clampToMaxLength,
  sanitizeFreeText,
} from '@/lib/input-security';
import {
  canTransitionPullQuoteStatus,
  MAX_PUBLISHED_QUOTES_PER_SESSION,
  normalizePullQuoteText,
  PULL_QUOTE_MAX_CHARS,
  resolveTranscriptForExtraction,
} from '@/lib/pull-quotes';
import { extractPullQuoteCandidates } from '@/lib/pull-quotes-server';

function revalidatePullQuoteSurfaces(eventSlug: string) {
  revalidatePath(`/organizer/events/${eventSlug}/pull-quotes`);
  revalidatePath(`/events/${eventSlug}/recap`);
  revalidatePath(`/events/${eventSlug}/speakers`);
  revalidatePath(`/events/${eventSlug}/schedule`);
}

async function loadOwnedEvent(slug: string) {
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');
  return event;
}

const extractSchema = z.object({
  eventSlug: z.string().min(1).max(200),
  sessionId: z.string().min(1).max(200),
  transcriptText: z.string().max(100_000).optional(),
  replaceCandidates: z.boolean().optional(),
});

/**
 * Extract pull-quote candidates from a session transcript paste (or long
 * description fallback). Never publishes — rows land as CANDIDATE.
 */
export async function extractSessionPullQuotes(input: z.infer<typeof extractSchema>) {
  await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
  const parsed = extractSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: 'Invalid input' };
  }

  const event = await loadOwnedEvent(parsed.data.eventSlug);
  const session = await prisma.session.findFirst({
    where: { id: parsed.data.sessionId, eventId: event.id },
    select: {
      id: true,
      title: true,
      speakerName: true,
      description: true,
      recordingUrl: true,
    },
  });
  if (!session) {
    return { ok: false as const, error: 'Session not found for this event' };
  }

  const resolved = resolveTranscriptForExtraction({
    pastedText: parsed.data.transcriptText,
    fallbackText: session.description,
  });
  if (!resolved) {
    return {
      ok: false as const,
      error:
        'Paste a session transcript (or a long description) before extracting pull quotes. Recording URL alone is not enough — attach transcript text from the #165 intake when available.',
    };
  }

  const { candidates, usedAi } = await extractPullQuoteCandidates({
    transcript: resolved.text,
    speakerName: session.speakerName,
    sessionTitle: session.title,
    limit: 3,
  });

  if (candidates.length === 0) {
    return {
      ok: false as const,
      error: 'No quotable lines found. Try a longer transcript or add a manual quote.',
    };
  }

  if (parsed.data.replaceCandidates) {
    await prisma.sessionPullQuote.deleteMany({
      where: {
        sessionId: session.id,
        status: 'CANDIDATE',
      },
    });
  }

  const existingCount = await prisma.sessionPullQuote.count({
    where: { sessionId: session.id },
  });

  await prisma.sessionPullQuote.createMany({
    data: candidates.map((c, i) => ({
      eventId: event.id,
      sessionId: session.id,
      quoteText: c.quoteText,
      speakerName: c.speakerName,
      source: c.source,
      sourceExcerpt: c.sourceExcerpt,
      status: 'CANDIDATE' as const,
      displayOrder: existingCount + i,
    })),
  });

  revalidatePullQuoteSurfaces(event.slug);
  return {
    ok: true as const,
    created: candidates.length,
    usedAi,
    transcriptSource: resolved.source,
  };
}

const updateSchema = z.object({
  eventSlug: z.string().min(1).max(200),
  quoteId: z.string().min(1).max(200),
  quoteText: z.string().min(1).max(PULL_QUOTE_MAX_CHARS + 40).optional(),
  speakerName: z.string().max(120).nullable().optional(),
  status: z.enum(['CANDIDATE', 'SELECTED', 'PUBLISHED', 'REJECTED']).optional(),
});

/**
 * Organizer edit + status transition. Publishing is explicit — never automatic.
 */
export async function updateSessionPullQuote(input: z.infer<typeof updateSchema>) {
  await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: 'Invalid input' };
  }

  const event = await loadOwnedEvent(parsed.data.eventSlug);
  const quote = await prisma.sessionPullQuote.findFirst({
    where: { id: parsed.data.quoteId, eventId: event.id },
    select: {
      id: true,
      sessionId: true,
      status: true,
      quoteText: true,
      speakerName: true,
    },
  });
  if (!quote) {
    return { ok: false as const, error: 'Quote not found' };
  }

  const data: {
    quoteText?: string;
    speakerName?: string | null;
    status?: PullQuoteStatus;
    publishedAt?: Date | null;
  } = {};

  if (parsed.data.quoteText !== undefined) {
    const normalized = normalizePullQuoteText(
      clampToMaxLength(sanitizeFreeText(parsed.data.quoteText), PULL_QUOTE_MAX_CHARS + 40),
    );
    if (!normalized) {
      return {
        ok: false as const,
        error: `Quote must be between 24 and ${PULL_QUOTE_MAX_CHARS} characters.`,
      };
    }
    data.quoteText = normalized;
  }

  if (parsed.data.speakerName !== undefined) {
    const name = parsed.data.speakerName?.trim()
      ? clampToMaxLength(sanitizeFreeText(parsed.data.speakerName), 120)
      : null;
    data.speakerName = name;
  }

  if (parsed.data.status !== undefined) {
    if (!canTransitionPullQuoteStatus(quote.status, parsed.data.status)) {
      return {
        ok: false as const,
        error: `Cannot move quote from ${quote.status} to ${parsed.data.status}`,
      };
    }

    if (parsed.data.status === 'PUBLISHED') {
      const publishedCount = await prisma.sessionPullQuote.count({
        where: {
          sessionId: quote.sessionId,
          status: 'PUBLISHED',
          NOT: { id: quote.id },
        },
      });
      if (publishedCount >= MAX_PUBLISHED_QUOTES_PER_SESSION) {
        return {
          ok: false as const,
          error: `At most ${MAX_PUBLISHED_QUOTES_PER_SESSION} published quotes per session. Unpublish one first.`,
        };
      }
      data.publishedAt = new Date();
    } else if (quote.status === 'PUBLISHED') {
      data.publishedAt = null;
    }

    data.status = parsed.data.status as PullQuoteStatus;
  }

  await prisma.sessionPullQuote.update({
    where: { id: quote.id },
    data,
  });

  revalidatePullQuoteSurfaces(event.slug);
  return { ok: true as const };
}

const manualSchema = z.object({
  eventSlug: z.string().min(1).max(200),
  sessionId: z.string().min(1).max(200),
  quoteText: z.string().min(1).max(PULL_QUOTE_MAX_CHARS + 40),
  speakerName: z.string().max(120).optional(),
});

/** Add a single manual quote as SELECTED (ready for card download). */
export async function createManualPullQuote(input: z.infer<typeof manualSchema>) {
  await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
  const parsed = manualSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: 'Invalid input' };
  }

  const event = await loadOwnedEvent(parsed.data.eventSlug);
  const session = await prisma.session.findFirst({
    where: { id: parsed.data.sessionId, eventId: event.id },
    select: { id: true, speakerName: true },
  });
  if (!session) {
    return { ok: false as const, error: 'Session not found for this event' };
  }

  const normalized = normalizePullQuoteText(
    clampToMaxLength(sanitizeFreeText(parsed.data.quoteText), PULL_QUOTE_MAX_CHARS + 40),
  );
  if (!normalized) {
    return {
      ok: false as const,
      error: `Quote must be between 24 and ${PULL_QUOTE_MAX_CHARS} characters.`,
    };
  }

  const count = await prisma.sessionPullQuote.count({
    where: { sessionId: session.id },
  });

  const speaker =
    parsed.data.speakerName?.trim()
      ? clampToMaxLength(sanitizeFreeText(parsed.data.speakerName), 120)
      : session.speakerName;

  const created = await prisma.sessionPullQuote.create({
    data: {
      eventId: event.id,
      sessionId: session.id,
      quoteText: normalized,
      speakerName: speaker,
      source: 'MANUAL',
      status: 'SELECTED',
      displayOrder: count,
    },
    select: { id: true },
  });

  revalidatePullQuoteSurfaces(event.slug);
  return { ok: true as const, quoteId: created.id };
}

export async function deleteSessionPullQuote(eventSlug: string, quoteId: string) {
  await requireEventPermission('event:manage', { eventSlug });
  const event = await loadOwnedEvent(eventSlug);
  const result = await prisma.sessionPullQuote.deleteMany({
    where: { id: quoteId, eventId: event.id },
  });
  if (result.count === 0) {
    return { ok: false as const, error: 'Quote not found' };
  }
  revalidatePullQuoteSurfaces(event.slug);
  return { ok: true as const };
}
