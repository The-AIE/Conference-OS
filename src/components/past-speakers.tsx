/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * PastSpeakers: real speaker roster from the events run on this platform —
 * name, title, company, photo. A homepage-scale highlight, not the full
 * flip-card session detail (see SpeakerCard) used on the speaker directory.
 *
 * When eventSlug is present, tiles link to that event's schedule (no session
 * fragment — past schedule pages may not expose live #session-* ids, and the
 * public link crawler rejects dangling fragments). SpeakerCard keeps the
 * deeper schedule#session-* links for in-event surfaces (#833).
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
 * Same-origin and remote portraits share one <img> path so we do not need
 * a per-tenant remotePatterns allowlist (and do not special-case legacy
 * conference brand hosts). #918: homepage tiles use the bleed trading-card
 * frame, not circular crops.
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
    // allthingsai.org (and its 2025/2026 subdomains) was rejected here
    // pre-#1116/#1118: at the time it was an uncontrolled third-party host.
    // It is now the deliberately mined source for this install's real
    // speaker photos, and IMAGE_REMOTE_HOSTS + CSP img-src both allow it —
    // rejecting it here just meant these portraits fell back to initials
    // even though CSP would have rendered them fine.
    // DiceBear robots are seed placeholders, not portraits. Current seeds
    // ship painted assets under public/avatars/ (#717), but a database
    // seeded before that still carries these URLs — degrade to initials
    // (grid) / drop (marquee) rather than advertising placeholder bots
    // (2026-07-27, Mark).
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
        // Link to the event schedule (not #session-…) — past-event schedule
        // rows may not expose the same session element ids the crawler checks
        // on live schedule pages, and homepage past tiles must not introduce
        // dangling fragments (#833 + internal-links e2e).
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
