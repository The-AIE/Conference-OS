/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

'use client';

import { useState } from 'react';
import { SpeakerPortraitFrame } from '@/components/speaker-portrait-frame';
import {
  speakerWallTilesFor,
  speakerWallYears,
  type HomepageWallSpeaker,
} from '@/lib/homepage-speakers';

function WallTile({ speaker }: { speaker: HomepageWallSpeaker }) {
  const face = (
    <>
      <span className="block aspect-square overflow-hidden rounded-lg bg-[#0B1426] ring-1 ring-white/10">
        <SpeakerPortraitFrame name={speaker.name} photo={speaker.photo} />
      </span>
      <span className="mt-2 block text-sm font-medium leading-tight text-white [overflow-wrap:anywhere]">
        {speaker.name}
      </span>
      {speaker.company ? (
        <span className="mt-0.5 block text-xs leading-snug text-white/70 [overflow-wrap:anywhere]">
          {speaker.company}
        </span>
      ) : null}
      <span className="mt-0.5 block text-xs text-white/70" data-speaker-year>
        {speaker.year}
      </span>
    </>
  );

  if (!speaker.talkHref) return <div className="relative">{face}</div>;

  return (
    <a
      href={speaker.talkHref}
      className="group relative block rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF]"
      data-speaker-talk-link
    >
      {face}
      {/* After the name in DOM order, so the link reads name first. A hover
          or focus state, not an entrance: opacity only, no movement. */}
      <span className="absolute inset-x-0 top-0 flex aspect-square items-end rounded-lg bg-[#0B1426]/90 p-2 text-left text-xs font-medium leading-snug text-white opacity-0 motion-safe:transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
        {speaker.talkTitle}
      </span>
    </a>
  );
}

export function SpeakerWall({
  speakers,
  limit,
  yearFilter,
}: {
  speakers: readonly HomepageWallSpeaker[];
  limit: number;
  yearFilter: boolean;
}) {
  const [selected, setSelected] = useState<number | 'all'>('all');
  const years = speakerWallYears(speakers);
  const showChips = yearFilter && years.length > 1;
  const active = showChips && years.includes(selected as number) ? selected : 'all';
  const visible = speakerWallTilesFor(speakers, active, limit);
  if (speakers.length === 0) return null;

  return (
    <div data-speaker-style="wall">
      {showChips ? (
        <div
          role="group"
          aria-label="Filter speakers by year"
          className="mb-8 flex flex-wrap justify-center gap-2"
        >
          {(['all', ...years] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={active === option}
              onClick={() => setSelected(option)}
              className="min-h-11 min-w-11 rounded-full px-5 text-sm font-medium ring-1 ring-white/30 transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF] aria-pressed:bg-[#66AAFF] aria-pressed:text-[#0B1426] aria-pressed:ring-[#66AAFF] text-white/85"
            >
              {option === 'all' ? 'All' : option}
            </button>
          ))}
        </div>
      ) : null}
      {/* Three columns on phones: at four, a long company name ("Tech Skills
          Transformations") ran into the next tile at 390px. */}
      <ul className="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 lg:grid-cols-8">
        {visible.map((speaker) => (
          <li key={`${speaker.year}:${speaker.name}`}>
            <WallTile speaker={speaker} />
          </li>
        ))}
      </ul>
    </div>
  );
}
