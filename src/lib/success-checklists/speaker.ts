/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { speakerReadinessState } from '@/lib/speaker-readiness';
import {
  finalizeChecklist,
  hasTimestamp,
  type SuccessChecklist,
  type SuccessChecklistItem,
} from './types';

export type SpeakerSuccessInput = {
  eventSlug?: string | null;
  /** Public share-kit path from the released-session lookup; omitted when hidden. */
  publicShareKitHref?: string | null;
  cfp: {
    status: string;
    bio: string | null;
    photoUrl: string | null;
    slidesUrl: string | null;
    avNeeds: string | null;
    sessionId?: string | null;
  };
  session?: {
    startTime?: Date | string | null;
    slidesUrl?: string | null;
  } | null;
};

/**
 * Build speaker readiness checklist from CfpSubmission + linked Session.
 * AFTER phase omitted — no reliable post-talk signal without new persistence.
 */
export function buildSpeakerSuccessChecklist(
  input: SpeakerSuccessInput
): SuccessChecklist {
  const href = '/speaker';
  const items: SuccessChecklistItem[] = [];
  const readiness = speakerReadinessState({
    status: input.cfp.status,
    bio: input.cfp.bio,
    photoUrl: input.cfp.photoUrl,
    slidesUrl: input.cfp.slidesUrl,
    avNeeds: input.cfp.avNeeds,
    sessionSlidesUrl: input.session?.slidesUrl ?? null,
  });

  items.push({
    id: 'confirm_participation',
    title: 'Confirm participation',
    description: readiness.confirmedOk
      ? 'Your talk is confirmed. Keep bio, photo, and logistics up to date.'
      : 'Accept the invitation and confirm you will speak.',
    href,
    phase: 'before',
    done: readiness.confirmedOk,
    optional: false,
  });

  items.push({
    id: 'submit_bio',
    title: 'Submit your bio',
    description: 'A published bio helps attendees decide which sessions to attend.',
    href,
    phase: 'before',
    done: readiness.bioOk,
    optional: false,
  });

  items.push({
    id: 'submit_photo',
    title: 'Submit a headshot',
    description: 'Upload a photo for the speaker page and signage.',
    href,
    phase: 'before',
    done: readiness.photoOk,
    optional: false,
  });

  items.push({
    id: 'upload_slides',
    title: 'Upload slides',
    description: 'Share your deck before the session so AV and recordings stay in sync.',
    href,
    phase: 'before',
    done: readiness.slidesOk,
    optional: false,
  });

  items.push({
    id: 'av_needs',
    title: 'Share AV needs',
    description: 'Tell organizers about mic, display, or other stage requirements.',
    href,
    phase: 'before',
    done: readiness.avOk,
    optional: false,
  });

  const sessionScheduled =
    Boolean(input.cfp.sessionId) &&
    hasTimestamp(input.session?.startTime ?? null);
  items.push({
    id: 'session_scheduled',
    title: 'Session scheduled',
    description: sessionScheduled
      ? 'Your session has a slot on the published schedule.'
      : 'Waiting for organizers to assign a room and start time.',
    href: input.eventSlug
      ? `/events/${input.eventSlug}/schedule`
      : href,
    phase: 'during',
    done: sessionScheduled,
    optional: false,
  });

  const shareKitHref = input.publicShareKitHref?.trim() ?? '';
  if (shareKitHref) {
    items.push({
      id: 'share_kit',
      title: 'Open your public share kit',
      description:
        'Announce this released talk with the public speaker kit for social cards and copy.',
      href: shareKitHref,
      phase: 'during',
      done: false,
      optional: true,
    });
  }

  return finalizeChecklist('speaker', items);
}
