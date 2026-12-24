/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';
import { prisma } from '@/lib/db';
import { activeSponsorAdmin } from '@/lib/sponsor-access';

// A general portal grant may be a legacy company link. Editing requires
// current administrator membership on this exact non-demo sponsorship.
export function companyEditor(clerkUserId: string) {
  return { ...activeSponsorAdmin, clerkUserId, eventSponsor: { event: { demoMode: false } } };
}

export function companyLogoAccess(eventSponsorId: string, actorId: string) {
  return prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, reps: { some: companyEditor(actorId) } },
    select: { sponsorId: true, eventId: true },
  });
}
