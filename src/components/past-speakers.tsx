/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Show real past-speaker portraits and details as homepage highlights. Link tiles to an event's
 * schedule without #session-* fragments because archived pages may not expose those IDs; in-event
 * SpeakerCard links retain deeper targets.
 */

import Link from 'next/link';
import { SpeakerTradingCardFace } from '@/components/speaker-portrait-frame';

export interface PastSpeaker {
  name: string;
  title?: string | null;
  company?: string | null;
  /** Organizer-authored card copy for a future opt-in flip style. */
  blurb?: string | null;
  photo?: string | null;
  /** Completed-event slug for schedule click-through. */
  eventSlug?: string | null;
  /** Title of the session this tile represents (the talk they gave). */
  talkTitle?: string | null;
  sessionId?: string | null;
}

/**
 * Accept same-origin and remote portraits through one image path without per-tenant remotePatterns.
 * The rectangular trading-card frame preserves artwork that circular crops would hide.
 */
function isSameOriginPhoto(photo: string): boolean {
  return photo.startsWith('/') && !photo.startsWith('//');
}

/**
 * Drop hotlinks to hosts we no longer control for product branding.
 */
export function isUsableSpeakerPhoto(photo: string): boolean {
  if (isSameOriginPhoto(photo)) return true;
  try {
    const { hostname, protocol } = new URL(photo);
    // External photos must be HTTPS only (no mixed-content http:).
    if (protocol !== 'https:') return false;
    // Reject DiceBear seed placeholders so missing portraits become initials or disappear instead of
    // showing robot avatars. Other HTTPS hosts remain candidates subject to IMAGE_REMOTE_HOSTS and CSP
    // img-src.
    if (hostname === 'api.dicebear.com' || hostname.endsWith('.dicebear.com')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function PastSpeakers({ speakers }: { speakers: PastSpeaker[] }) {
  if (speakers.length === 0) return null;

  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      {speakers.map((speaker) => {
        const photo =
          speaker.photo && isUsableSpeakerPhoto(speaker.photo)
            ? speaker.photo
            : null;
        // Link to the event schedule without a session fragment because archived schedules may not expose
        // live-page element IDs.
        const href = speaker.eventSlug
          ? `/events/${speaker.eventSlug}/schedule`
          : null;

        const subtitle = [speaker.title, speaker.company]
          .filter(Boolean)
          .join(' at ');

        const card = (
          <SpeakerTradingCardFace
            name={speaker.name}
            photo={photo}
            subtitle={subtitle || null}
            heading={
              <h3 className="text-sm font-semibold leading-tight text-white">
                {speaker.name}
              </h3>
            }
          />
        );

        const shellClass =
          'group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#66AAFF]/60';

        if (href) {
          return (
            <Link key={speaker.name} href={href} className={shellClass}>
              {card}
            </Link>
          );
        }

        return (
          <div key={speaker.name} className={shellClass}>
            {card}
          </div>
        );
      })}
    </div>
  );
}
