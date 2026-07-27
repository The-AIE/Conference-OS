'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';

/*
 * CompanyMarquee: auto-scrolling ticker of the people and organizations
 * represented at events run on ConferenceOS (real sponsor + speaker data —
 * not fabricated logos or stock faces).
 *
 * Two kinds of entry (2026-07-27, Mark): `company` renders the sponsor
 * logo white-inverted at wordmark height; `person` renders the speaker
 * portrait as a round face chip, untinted — the invert filter that makes
 * logos legible would posterize a photograph. Companies without a real
 * logo fall back to their name as text (see src/lib/company-logos.ts for
 * why Clearbit lookups are gone); a person whose portrait fails to load
 * drops out instead — a text-only name floating in the strip reads as a
 * rendering bug, and the PastSpeakers grid below already names them.
 *
 * CSS animation (.ata-ticker-track) drives the scroll, no client JS
 * needed for the motion itself — only the per-item error fallback
 * requires 'use client'.
 */

export interface MarqueeEntry {
  name: string;
  imageUrl: string | null;
  kind: 'company' | 'person';
}

function MarqueeItem({ entry }: { entry: MarqueeEntry }) {
  const [errored, setErrored] = useState(false);

  if (entry.kind === 'person') {
    // Render nothing at all — the wrapper div lives in here so a failed
    // portrait doesn't leave an empty flex item eating a gap in the strip.
    if (!entry.imageUrl || errored) return null;
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={entry.imageUrl}
        alt={entry.name}
        title={entry.name}
        width={40}
        height={40}
        loading="lazy"
        decoding="async"
        className="h-10 w-10 shrink-0 rounded-full border border-white/15 object-cover opacity-80 transition-opacity duration-150 hover:opacity-100"
        onError={() => setErrored(true)}
      />
    );
  }

  if (entry.imageUrl && !errored) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={entry.imageUrl}
        alt={entry.name}
        title={entry.name}
        width={140}
        height={28}
        loading="lazy"
        decoding="async"
        className="h-6 w-auto max-w-[140px] shrink-0 object-contain opacity-70 brightness-0 invert transition-opacity duration-150 hover:opacity-100 sm:h-7"
        onError={() => setErrored(true)}
      />
    );
  }

  return (
    <span className="shrink-0 whitespace-nowrap text-lg font-bold text-white/55 sm:text-xl">
      {entry.name}
    </span>
  );
}

export function CompanyMarquee({ items }: { items: MarqueeEntry[] }) {
  if (items.length === 0) return null;

  // Duplicate the list so the CSS translateX(-50%) loop is seamless.
  const looped = [...items, ...items];

  return (
    <div className="overflow-hidden py-2" style={{ maskImage: 'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)' }}>
      <div className="ata-ticker-track flex w-max items-center gap-10 sm:gap-16">
        {looped.map((entry, i) => (
          // The flex gap applies per child, so MarqueeItem returning null
          // must mean no child at all — hence no intermediate wrapper here.
          <MarqueeItem key={`${entry.name}-${i}`} entry={entry} />
        ))}
      </div>
    </div>
  );
}
