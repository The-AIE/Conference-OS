/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Recording-first public page for a past virtual event that is one YouTube
 * recording (src/lib/recording-event.ts decides which events qualify). The
 * recording is the point, so it leads: title, date and presenter, then the
 * click-to-play player with a prominent "Watch on YouTube" button beside the
 * Meetup listing and any materials.
 */

import Link from 'next/link';
import { ArrowLeft, Calendar, Clock, ExternalLink, FileText, Mic, PlayCircle } from 'lucide-react';
import { RecordingPlayer } from '@/components/recording-player';
import { youtubeWatchUrl } from '@/lib/recording-event';

export type RecordingEventViewProps = {
  youtubeId: string;
  event: {
    name: string;
    description: string | null;
    startDate: Date;
    endDate: Date;
    timezone: string;
    bannerUrl: string | null;
    /** The Meetup listing the recording came from. */
    websiteUrl: string | null;
  };
  session: {
    speakerName: string | null;
    speakerCompany: string | null;
    tags: string[];
    slidesUrl: string | null;
  };
};

function formatRecordedOn(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      dateStyle: 'long',
      timeZone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(date);
  }
}

export function RecordingEventView({ youtubeId, event, session }: RecordingEventViewProps) {
  const minutes = Math.round((event.endDate.getTime() - event.startDate.getTime()) / 60_000);
  const formatLabel = session.tags.find((t) => t.trim()) ?? null;
  const presenter = session.speakerName?.trim()
    ? [session.speakerName.trim(), session.speakerCompany?.trim()].filter(Boolean).join(', ')
    : null;
  const watchUrl = youtubeWatchUrl(youtubeId);
  const meetupUrl = event.websiteUrl?.startsWith('https://') ? event.websiteUrl : null;
  const slidesUrl = session.slidesUrl?.startsWith('https://') ? session.slidesUrl : null;

  return (
    <div className="min-h-screen bg-space-900 text-white">
      <div className="mx-auto max-w-5xl px-4 pt-8 pb-16 sm:px-6 sm:pt-12 lg:px-8">
        <Link
          href="/#past"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-400 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          All events
        </Link>

        <header className="mt-6" data-testid="recording-event-header">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex rounded-full bg-rocket-400/15 px-2.5 py-0.5 text-xs font-medium text-rocket-300">
              Virtual
            </span>
            {formatLabel && (
              <span className="inline-flex rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-medium text-gray-200">
                {formatLabel}
              </span>
            )}
            <span className="inline-flex items-center gap-1 rounded-full bg-nebula-400/15 px-2.5 py-0.5 text-xs font-medium text-nebula-300">
              <PlayCircle className="h-3.5 w-3.5" aria-hidden />
              Recording
            </span>
          </div>
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl">
            {event.name}
          </h1>
          <ul className="mt-4 flex flex-col gap-2 text-sm text-gray-300 sm:flex-row sm:flex-wrap sm:gap-x-6">
            <li className="flex items-center gap-2">
              <Calendar className="h-4 w-4 text-nebula-400" aria-hidden />
              Recorded {formatRecordedOn(event.startDate, event.timezone)}
            </li>
            {presenter && (
              <li className="flex items-center gap-2">
                <Mic className="h-4 w-4 text-nebula-400" aria-hidden />
                {presenter}
              </li>
            )}
            {minutes > 0 && (
              <li className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-nebula-400" aria-hidden />
                {minutes} min
              </li>
            )}
          </ul>
        </header>

        <section aria-label="Recording" id="recording" className="mt-8">
          <RecordingPlayer videoId={youtubeId} title={event.name} posterUrl={event.bannerUrl} />
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <a
              href={watchUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="recording-watch-cta"
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-rocket-700 px-5 py-3 text-base font-semibold text-white shadow-sm transition-colors hover:bg-rocket-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rocket-300 focus-visible:ring-offset-2 focus-visible:ring-offset-space-900"
            >
              <PlayCircle className="h-5 w-5" aria-hidden />
              Watch on YouTube
              <span className="sr-only">(opens in a new tab)</span>
            </a>
            {meetupUrl && (
              <a
                href={meetupUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/20 px-5 py-3 text-base font-medium text-white transition-colors hover:border-white/40 hover:bg-white/5"
              >
                View on Meetup
                <ExternalLink className="h-4 w-4" aria-hidden />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
            {slidesUrl && (
              <a
                href={slidesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/20 px-5 py-3 text-base font-medium text-white transition-colors hover:border-white/40 hover:bg-white/5"
              >
                <FileText className="h-4 w-4" aria-hidden />
                Materials
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
          </div>
        </section>

        {event.description?.trim() && (
          <section aria-labelledby="recording-about-heading" className="mt-12 max-w-3xl">
            <h2 id="recording-about-heading" className="text-xl font-semibold text-white">
              About this session
            </h2>
            <p className="mt-3 text-base leading-relaxed text-gray-300">{event.description}</p>
          </section>
        )}
      </div>
    </div>
  );
}
