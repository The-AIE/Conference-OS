'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requirePageActor } from '@/lib/auth';
import { withSerializableRetry } from '@/lib/prisma-retry';
import { companyEditor } from '@/lib/sponsor-company-access';
import { companyProfile, type CompanyProfileInput } from '@/lib/sponsor-company-profile';
import { slugify } from '@/lib/slug';

const unavailable = { success: false, error: 'Company editing is unavailable. Refresh your sponsorship and try again.' } as const;

export async function saveCompanyProfileAction(eventSponsorId: string, input: CompanyProfileInput) {
  const actor = await requirePageActor('/sponsor').catch(() => null);
  if (!actor || !z.string().trim().min(1).max(128).safeParse(eventSponsorId).success) return unavailable;
  const parsed = companyProfile.safeParse(input);
  if (!parsed.success) return { success: false, error: 'Check the company name, website and HTTPS logo URL.' } as const;

  try {
    const saved = await withSerializableRetry(async tx => {
      const scope = { id: eventSponsorId, reps: { some: companyEditor(actor.id) } };
      const target = await tx.eventSponsor.findFirst({
        where: scope,
        select: { sponsorId: true, sponsor: { select: { companyName: true } } },
      });
      if (!target) return null;
      const updated = await tx.sponsor.update({
        where: { id: target.sponsorId, events: { some: scope } },
        data: parsed.data,
        select: { events: { select: { id: true, event: { select: { slug: true } } } } },
      });
      return { events: updated.events, priorName: target.sponsor.companyName };
    });
    if (!saved) return unavailable;
    revalidatePath('/sponsor');
    for (const { id, event } of saved.events) {
      revalidatePath('/sponsor/' + id);
      const path = '/events/' + event.slug;
      revalidatePath(path);
      for (const section of ['sponsors', 'partners']) {
        const list = path + '/' + section;
        revalidatePath(list);
        for (const key of new Set([id, slugify(saved.priorName), slugify(parsed.data.companyName)])) {
          if (key) revalidatePath(list + '/' + key);
        }
      }
    }
    return { success: true } as const;
  } catch {
    return unavailable;
  }
}
