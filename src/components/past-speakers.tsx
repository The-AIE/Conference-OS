/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * PastSpeakers: real speaker roster from the events run on this platform —
 * name, title, company, photo. A homepage-scale highlight, not the full
 * flip-card session detail (see SpeakerCard) used on the speaker directory.
 */

import Image from 'next/image';
import { personInitials } from '@/lib/person-avatar';

export interface PastSpeaker {
  name: string;
  title?: string | null;
  company?: string | null;
  photo?: string | null;
}

/**
 * Same-origin paths can go through next/image. Absolute URLs may come from
 * any organizer-controlled host; keep them on a plain <img> so we do not need
 * a per-tenant remotePatterns allowlist (and do not special-case legacy
 * conference brand hosts).
 */
function isSameOriginPhoto(photo: string): boolean {
  return photo.startsWith('/') && !photo.startsWith('//');
}

/**
 * Drop hotlinks to hosts we no longer control for product branding.
 * Exported: the homepage marquee applies the same gate before putting a
 * portrait in the scroller, so the two surfaces cannot disagree about
 * which photos are usable.
 */
export function isUsableSpeakerPhoto(photo: string): boolean {
  if (isSameOriginPhoto(photo)) return true;
  try {
    const { hostname, protocol } = new URL(photo);
    // External photos must be HTTPS only (no mixed-content http:).
    if (protocol !== 'https:') return false;
    if (hostname === 'allthingsai.org' || hostname.endsWith('.allthingsai.org')) {
      return false;
    }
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

        return (
          <div
            key={speaker.name}
            className="group flex flex-col items-center rounded-lg border border-white/10 bg-white/[0.03] p-4 text-center transition-all duration-150 hover:border-[#66AAFF]/30"
          >
            {photo && isSameOriginPhoto(photo) ? (
              <Image
                src={photo}
                alt={speaker.name}
                width={80}
                height={80}
                sizes="(min-width: 640px) 80px, 64px"
                quality={70}
                loading="lazy"
                className="mb-3 h-16 w-16 rounded-full object-cover ring-2 ring-white/10 sm:h-20 sm:w-20"
              />
            ) : photo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={photo}
                alt={speaker.name}
                width={80}
                height={80}
                loading="lazy"
                decoding="async"
                className="mb-3 h-16 w-16 rounded-full object-cover ring-2 ring-white/10 sm:h-20 sm:w-20"
              />
            ) : (
              <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-[#0055FF]/15 text-lg font-bold text-[#66AAFF] ring-2 ring-white/10 sm:h-20 sm:w-20">
                {personInitials(speaker.name)}
              </div>
            )}
            <h3 className="text-sm font-semibold text-white">{speaker.name}</h3>
            {(speaker.title || speaker.company) && (
              <p className="mt-1 line-clamp-2 text-xs text-white/50">
                {[speaker.title, speaker.company].filter(Boolean).join(' at ')}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
