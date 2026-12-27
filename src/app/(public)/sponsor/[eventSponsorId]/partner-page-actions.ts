'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requirePageActor } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { logWarn } from '@/lib/logger';
import { publishPartnerPage, savePartnerPageDraft } from '@/lib/partner-page';
import { slugify } from '@/lib/slug';

const unavailable = {
  success: false,
  error: 'Partner page editing is unavailable. Refresh and try again.',
} as const;
const conflict = {
  success: false,
  error: 'This page changed. Refresh and try again.',
} as const;
const invalid = {
  success: false,
  error: 'Check the partner name, links and description.',
} as const;
const legacy = {
  success: false,
  error: 'This partner page cannot be created until its public path is shortened.',
} as const;

const eventSponsorId = z.string().trim().min(1).max(128);
const revision = z.number().int().min(0).max(2147483646);

async function refresh(eventSponsorId: string) {
  revalidatePath('/sponsor');
  revalidatePath('/sponsor/' + eventSponsorId);
  const row = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: {
      event: { select: { slug: true } },
      sponsor: { select: { companyName: true } },
      partnerPage: { select: { slug: true, legacySlug: true } },
    },
  });
  if (!row) return;
  const base = '/events/' + row.event.slug + '/partners';
  revalidatePath(base);
  for (const key of new Set([
    eventSponsorId, slugify(row.sponsor.companyName), row.partnerPage?.slug, row.partnerPage?.legacySlug,
  ])) {
    if (key) revalidatePath(base + '/' + key);
  }
}

function respond(result: Awaited<ReturnType<typeof savePartnerPageDraft>>) {
  if (result.ok) return { success: true as const, revision: result.revision, pageId: result.pageId };
  if (result.reason === 'conflict') return conflict;
  if (result.reason === 'invalid') return invalid;
  if (result.reason === 'legacy-path') return legacy;
  return unavailable;
}

async function finish(
  sponsorId: string,
  result: Awaited<ReturnType<typeof savePartnerPageDraft>>,
) {
  if (result.ok) {
    try {
      await refresh(sponsorId);
    } catch (error) {
      logWarn('Partner page cache refresh failed after a committed write', {
        scope: 'partner-page',
        eventSponsorId: sponsorId,
        err: error instanceof Error ? error.message : 'unknown',
      });
    }
  }
  return respond(result);
}

export async function savePartnerPageAction(
  sponsorId: string,
  expectedRevision: number,
  draft: unknown,
) {
  const actor = await requirePageActor('/sponsor').catch(() => null);
  const parsedId = eventSponsorId.safeParse(sponsorId);
  const parsedRevision = revision.safeParse(expectedRevision);
  if (!actor || !parsedId.success || !parsedRevision.success) return unavailable;
  try {
    return await finish(parsedId.data, await savePartnerPageDraft(actor.id, {
      eventSponsorId: parsedId.data, revision: parsedRevision.data, draft,
    }));
  } catch {
    return unavailable;
  }
}

export async function publishPartnerPageAction(sponsorId: string, expectedRevision: number) {
  const actor = await requirePageActor('/sponsor').catch(() => null);
  const parsedId = eventSponsorId.safeParse(sponsorId);
  const parsedRevision = revision.safeParse(expectedRevision);
  if (!actor || !parsedId.success || !parsedRevision.success) return unavailable;
  try {
    return await finish(parsedId.data, await publishPartnerPage(actor.id, {
      eventSponsorId: parsedId.data, revision: parsedRevision.data,
    }));
  } catch {
    return unavailable;
  }
}
