/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';
import { cfpEditBlockReason } from '@/lib/cfp-submission-edit';
import { cfpEditSchema, parseCfpCoPresenters } from '@/lib/cfp-validation';
import { prisma } from '@/lib/db';
import { speakerPortalReadAccess, type SpeakerPortalActor } from '@/lib/speaker-portal';

export async function loadSpeakerProposalEditor(actor: SpeakerPortalActor, id: string) {
  const parsed = cfpEditSchema.shape.submissionId.safeParse(id);
  if (!actor.id.trim() || !parsed.success || parsed.data !== id) return null;
  const { where, owns } = await speakerPortalReadAccess(actor);
  const row = await prisma.cfpSubmission.findFirst({
    where: { ...where, id },
    select: {
      id: true, updatedAt: true, status: true, email: true, clerkUserId: true,
      firstName: true, lastName: true, bio: true, photoUrl: true,
      organization: true, jobTitle: true, linkedinUrl: true, xHandle: true,
      youtubeUrl: true, websiteUrl: true, talkTitle: true, talkAbstract: true,
      talkFormat: true, talkLevel: true, trackPreference: true, slidesUrl: true,
      videoUrl: true, speakerNotes: true, coPresentersJson: true,
      event: { select: {
        name: true, cfpOpen: true, cfpCloseDate: true, endDate: true, status: true, demoMode: true,
        tracks: { select: { id: true, name: true }, orderBy: { name: 'asc' } },
      } },
    },
  });
  if (!row || !owns(row)) return null;

  const summary = { eventName: row.event.name, status: row.status, title: row.talkTitle };
  const reason = cfpEditBlockReason(row.status, row.event, new Date());
  if (reason) return { ...summary, reason, editor: null };

  // Stored tracks are names, while the public form and save action take event track IDs.
  const tracks = row.event.tracks;
  const track = tracks.find(option => option.name === row.trackPreference);
  return {
    ...summary, reason: null,
    editor: {
      submissionId: row.id, expectedUpdatedAt: row.updatedAt.toISOString(),
      email: row.email, tracks, previousTrack: track ? null : row.trackPreference,
      fields: {
        firstName: row.firstName, lastName: row.lastName, bio: row.bio, photoUrl: row.photoUrl ?? '',
        organization: row.organization ?? '', jobTitle: row.jobTitle ?? '', linkedinUrl: row.linkedinUrl ?? '',
        xHandle: row.xHandle ?? '', youtubeUrl: row.youtubeUrl ?? '', websiteUrl: row.websiteUrl ?? '',
        talkTitle: row.talkTitle, talkAbstract: row.talkAbstract, talkFormat: row.talkFormat, talkLevel: row.talkLevel,
        trackPreference: track?.id ?? '', slidesUrl: row.slidesUrl ?? '', videoUrl: row.videoUrl ?? '',
        speakerNotes: row.speakerNotes ?? '', coPresenters: parseCfpCoPresenters(row.coPresentersJson),
      },
    },
  };
}

type Proposal = NonNullable<Awaited<ReturnType<typeof loadSpeakerProposalEditor>>>;
export type SpeakerProposalEditor = NonNullable<Proposal['editor']>;
