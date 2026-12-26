/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';
import { cfpEditBlockReason } from '@/lib/cfp-submission-edit';
import { prisma } from '@/lib/db';
import { speakerPortalReadAccess, type SpeakerPortalActor } from '@/lib/speaker-portal';

export async function loadSpeakerSubmissions(actor: SpeakerPortalActor) {
  const { where, owns, partial } = await speakerPortalReadAccess(actor);
  const submissions = await prisma.cfpSubmission.findMany({
    where,
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true, email: true, clerkUserId: true, talkTitle: true, status: true,
      event: { select: {
        name: true, cfpOpen: true, cfpCloseDate: true, endDate: true, status: true, demoMode: true,
      } },
    },
  });
  const now = new Date();
  const rows = submissions.filter(owns).map(row => ({
    id: row.id,
    eventName: row.event.name,
    talkTitle: row.talkTitle,
    status: row.status,
    editBlockReason: cfpEditBlockReason(row.status, row.event, now),
  }));
  return { rows, partial };
}

export type SpeakerSubmission = Awaited<ReturnType<typeof loadSpeakerSubmissions>>['rows'][number];
