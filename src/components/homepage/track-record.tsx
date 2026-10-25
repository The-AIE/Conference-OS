/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useId, type ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import {
  parseTrackRecordConfig,
  type TrackRecordConfig,
} from '@/components/homepage/track-record-config';
import {
  buildCountRules,
  buildTrackRecordData,
  fillSummaryTokens,
  isTrackRecordData,
  ribbonSentence,
  type TrackRecordData,
} from '@/components/homepage/track-record-data';
import { TrackRecordRibbon } from '@/components/homepage/track-record-ribbon';
import { prisma } from '@/lib/db';
import type { SectionDataLoader } from '@/lib/homepage-section-data';
import { createLogger } from '@/lib/logger';
import {
  hostedMeetupHistory,
  MEETUP_HISTORY,
  partnerMeetupIds,
  type MeetupHistoryEntry,
} from '@/lib/meetup-history';

export {
  parseTrackRecordConfig,
  TRACK_RECORD_ACCEPTED_SHAPE,
  type TrackRecordConfig,
} from '@/components/homepage/track-record-config';

declare module '@/lib/homepage-section-data' {
  interface SectionData {
    trackRecord?: Readonly<TrackRecordData>;
  }
}

const log = createLogger('homepage-track-record');
const DAY_MS = 86_400_000;

function databaseErrorCode(error: unknown): string | null {
  try {
    if (error === null || typeof error !== 'object') return null;
    const code: unknown = Reflect.get(error, 'code');
    return typeof code === 'string' ? code : null;
  } catch {
    return null;
  }
}

/**
 * The deployment's hosted history, or null when rows exist but no hosted class
 * is configured (the section then draws nothing).
 */
export function resolveHostedHistory(
  entries: readonly MeetupHistoryEntry[],
  hostedClass: string | undefined,
): MeetupHistoryEntry[] | null {
  try {
    return hostedMeetupHistory(entries, hostedClass);
  } catch (error) {
    log.warn('track record hosted class not configured', {
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * TRACK_RECORD section data (#1983): Meetup events this deployment hosted,
 * bucketed into the last 52 weeks with the conference weeks, plus what's next.
 * An empty reviewed history, or an empty table, yields no data, so the
 * section draws nothing. The hosted class is the deployment's configured
 * class; a missing class with history rows present draws no section.
 */
export const loadTrackRecordData: SectionDataLoader = async () => {
  const now = new Date();
  try {
    const [meetups, conferences] = await Promise.all([
      prisma.meetupEvent.findMany({
        select: { meetupId: true, title: true, dateTime: true, url: true },
        orderBy: { dateTime: 'asc' },
      }),
      prisma.event.findMany({
        where: {
          status: { in: ['PUBLISHED', 'COMPLETED'] },
          eventType: 'CONFERENCE',
          // A private conference must never mark a week on the public ribbon.
          OR: [{ visibility: null }, { visibility: 'PUBLIC' }],
          startDate: { lte: new Date(now.getTime() + 7 * DAY_MS) },
          endDate: { gte: new Date(now.getTime() - 371 * DAY_MS) },
        },
        select: { startDate: true, endDate: true },
      }),
    ]);
    const hosted = resolveHostedHistory(MEETUP_HISTORY, process.env.MEETUP_HOSTED_CLASS);
    // Reviewed history rows exist but this deployment has not configured which
    // class it hosts: draw no section rather than fail the page.
    if (!hosted) return {};
    const data = buildTrackRecordData({
      meetups,
      conferences,
      now,
      rules: buildCountRules(MEETUP_HISTORY, hosted, partnerMeetupIds(MEETUP_HISTORY)),
    });
    return data ? { trackRecord: data } : {};
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === 'P2021' || code === 'P2022') {
      log.warn('track record storage unavailable', { code });
      return {};
    }
    throw error;
  }
};

function TrackRecordSection({ config, data }: { config: TrackRecordConfig; data: TrackRecordData }) {
  const headingId = useId();
  const { membership, cta } = config;

  return (
    <section aria-labelledby={headingId} className="bg-space-900 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        {config.eyebrow ? (
          <p className="text-xs uppercase tracking-[0.18em] text-[#66AAFF]">{config.eyebrow}</p>
        ) : null}
        <h2
          id={headingId}
          className="mt-4 max-w-4xl text-balance text-4xl font-medium leading-tight text-white sm:text-6xl"
        >
          {config.title}
        </h2>
        {config.summary ? (
          <p className="mt-6 max-w-prose text-lg leading-relaxed text-white/60">
            {fillSummaryTokens(config.summary, data)}
          </p>
        ) : null}

        <TrackRecordRibbon weeks={data.weeks} sentence={ribbonSentence(data)} />

        {config.formats.length > 0 ? (
          <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {config.formats.map((format, index) => (
              <li key={`${index}:${format.title}`}>
                <h3 className="text-base font-medium text-white">{format.title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-white/60">{format.detail}</p>
              </li>
            ))}
          </ul>
        ) : null}

        {data.upcoming.length > 0 ? (
          <div className="mt-12">
            <h3 className="text-xs uppercase tracking-[0.18em] text-white/60">Next up</h3>
            <ul className="mt-3 divide-y divide-white/10 border-y border-white/10">
              {data.upcoming.map((event) => (
                <li key={`${event.dateTime}:${event.title}`} className="flex flex-wrap items-center gap-x-6 gap-y-1 py-2">
                  <time dateTime={event.dateTime} className="min-w-36 font-mono-stat text-sm text-white/60">
                    {event.dateLabel}
                  </time>
                  {event.url ? (
                    <a
                      href={event.url}
                      className="inline-flex min-h-11 items-center text-base font-medium text-white underline decoration-white/30 underline-offset-4 hover:decoration-white"
                    >
                      {event.title}
                    </a>
                  ) : (
                    <span className="inline-flex min-h-11 items-center text-base font-medium text-white">
                      {event.title}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {membership || cta ? (
          <div className="mt-12 flex flex-wrap items-end justify-between gap-6">
            {membership ? (
              <div>
                <p className="font-mono-stat text-3xl font-medium text-[#66AAFF]">{membership.value}</p>
                <p className="mt-1 text-base font-medium text-white">{membership.label}</p>
                <p className="mt-2 text-xs leading-relaxed text-white/60">
                  <span className="font-medium text-white/70">Source:</span> {membership.source}
                </p>
              </div>
            ) : null}
            {cta ? (
              <a
                href={cta.href}
                className="inline-flex min-h-11 items-center rounded-full bg-[#b93800] px-7 py-3 text-sm font-medium text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                {cta.label}
              </a>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** TRACK_RECORD renderer (#1983). Without loaded data it draws nothing. */
export function renderTrackRecord(ctx: HomeRenderContext, config: Record<string, unknown>): ReactNode {
  let data: unknown;
  try {
    data = ctx.sectionData.trackRecord;
  } catch {
    return null;
  }
  if (!isTrackRecordData(data)) return null;
  return <TrackRecordSection config={parseTrackRecordConfig(config)} data={data} />;
}
