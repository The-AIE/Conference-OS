/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';
import { cfpEditBlockReason } from '@/lib/cfp-submission-edit';
import { prisma } from '@/lib/db';
import { speakerPortalReadAccess, type SpeakerPortalActor } from '@/lib/speaker-portal';
import { SPEAKER_DECLINE_NOTE } from '@/lib/speaker-response';

export async function loadSpeakerSubmissions(actor: SpeakerPortalActor) {
  const { where, owns } = await speakerPortalReadAccess(actor);
  const rows = await prisma.cfpSubmission.findMany({
    where,
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true, email: true, clerkUserId: true, talkTitle: true, status: true,
      event: { select: {
        name: true, cfpOpen: true, cfpCloseDate: true, endDate: true, status: true, demoMode: true,
      } },
      // The response action records a decline as a withdrawal. Select only
      // evidence of this speaker's own response, never the text of any notes.
      _count: { select: { organizerNotes: { where: {
        authorClerkId: actor.id, stage: 'WITHDRAWN', body: SPEAKER_DECLINE_NOTE,
      } } } },
    },
  });
  const now = new Date();
  return rows.filter(owns).map(row => ({
    id: row.id,
    eventName: row.event.name,
    talkTitle: row.talkTitle,
    status: row.status,
    declinedInvitation: row.status === 'WITHDRAWN' && row.clerkUserId === actor.id && row._count.organizerNotes > 0,
    editBlockReason: cfpEditBlockReason(row.status, row.event, now),
  }));
}

export type SpeakerSubmission = Awaited<ReturnType<typeof loadSpeakerSubmissions>>[number];
