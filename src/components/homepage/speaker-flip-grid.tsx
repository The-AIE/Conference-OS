/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { SpeakerPortraitFrame } from '@/components/speaker-portrait-frame';
import { isUsableSpeakerPhoto } from '@/components/past-speakers';
import type { HomepageFlipSpeaker } from '@/lib/homepage-speakers';

export function SpeakerFlipGrid({
  speakers,
}: {
  speakers: readonly HomepageFlipSpeaker[];
}) {
  if (speakers.length === 0) return null;

  return (
    <ul
      className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
      data-speaker-style="flip"
    >
      {speakers.map((speaker, index) => {
        const photo =
          speaker.photo && isUsableSpeakerPhoto(speaker.photo)
            ? speaker.photo
            : null;

        return (
          <li key={`${index}:${speaker.name}`}>
            <article className="h-full rounded-xl bg-[#0B1426] ring-1 ring-white/15">
              <details className="group h-full">
                <summary className="h-full cursor-pointer list-none rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#66AAFF]/60 [&::-webkit-details-marker]:hidden">
                  <span className="relative block aspect-[4/3] overflow-hidden rounded-t-xl [perspective:900px]">
                    <span
                      className="relative block h-full w-full [transform-style:preserve-3d] motion-safe:duration-500 motion-safe:transition-transform group-hover:[transform:rotateY(180deg)] group-focus-within:[transform:rotateY(180deg)] group-open:[transform:rotateY(180deg)]"
                      data-speaker-turner
                    >
                      <span
                        className="absolute inset-0 block overflow-hidden [backface-visibility:hidden]"
                        data-speaker-face="front"
                      >
                        <SpeakerPortraitFrame name={speaker.name} photo={photo} />
                      </span>
                      <span
                        aria-hidden="true"
                        className="absolute inset-0 flex items-center justify-center overflow-hidden bg-gradient-to-br from-[#0B1426] via-[#17335c] to-[#307FE2] [backface-visibility:hidden] [transform:rotateY(180deg)]"
                        data-speaker-face="back"
                      >
                        <span className="h-28 w-28 rotate-45 rounded-[28px] bg-[#66AAFF]/20 ring-1 ring-[#66AAFF]/50" />
                      </span>
                    </span>
                  </span>

                  <span className="block p-5 text-left">
                    <h3 className="text-lg font-semibold leading-tight text-white">
                      {speaker.name}
                    </h3>
                    <span className="mt-2 block text-sm leading-snug text-white/70">
                      {speaker.title}
                    </span>
                    {speaker.blurb ? (
                      <span className="mt-4 block text-sm leading-relaxed text-white/60">
                        {speaker.blurb}
                      </span>
                    ) : null}
                    <span className="sr-only">
                      Toggle alternate visual for {speaker.name}
                    </span>
                  </span>
                </summary>
              </details>
            </article>
          </li>
        );
      })}
    </ul>
  );
}
