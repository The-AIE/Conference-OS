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

export interface PastSpeaker {
  name: string;
  title?: string | null;
  company?: string | null;
  photo?: string | null;
}

export function PastSpeakers({ speakers }: { speakers: PastSpeaker[] }) {
  if (speakers.length === 0) return null;

  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      {speakers.map((speaker) => (
        <div
          key={speaker.name}
          className="group flex flex-col items-center rounded-lg border border-white/10 bg-white/[0.03] p-4 text-center transition-all duration-150 hover:border-[#66AAFF]/30"
        >
          {speaker.photo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={speaker.photo}
              alt={speaker.name}
              width={80}
              height={80}
              loading="lazy"
              decoding="async"
              className="mb-3 h-16 w-16 rounded-full object-cover ring-2 ring-white/10 sm:h-20 sm:w-20"
            />
          ) : (
            <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-[#0055FF]/15 text-lg font-bold text-[#66AAFF] ring-2 ring-white/10 sm:h-20 sm:w-20">
              {speaker.name
                .split(' ')
                .map((n) => n[0])
                .join('')
                .slice(0, 2)
                .toUpperCase()}
            </div>
          )}
          <h3 className="text-sm font-semibold text-white">{speaker.name}</h3>
          {(speaker.title || speaker.company) && (
            <p className="mt-1 line-clamp-2 text-xs text-white/50">
              {[speaker.title, speaker.company].filter(Boolean).join(' at ')}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
