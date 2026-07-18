/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/*
 * EventSummaryChart: visual recap of the All Things AI 2026 conference.
 * Real figures, sourced from the official event-summary recap:
 * https://news.allthingsai.org/p/all-things-ai-2026-event-summary
 * Not placeholder/sample numbers — do not adjust without updating the source.
 * Rendered as semantic HTML/CSS so this below-the-fold chart does not ship an
 * entire client-side charting library during the homepage's critical path.
 */

const funnelData = [
  { stage: 'Overall registrations', value: 3477 },
  { stage: 'Unique registrations', value: 2408 },
  { stage: 'Workshop seats (sold out)', value: 1600 },
  { stage: 'Learners trained', value: 1600 },
];

const statTiles = [
  { value: '85', label: 'Featured speakers' },
  { value: '73', label: 'Sessions' },
  { value: '1,000', label: 'Scholarships awarded' },
  { value: '50+', label: 'Partner organizations' },
  { value: '39', label: 'U.S. states represented' },
  { value: '20', label: 'Countries represented' },
  { value: '3M+', label: 'Impressions across channels' },
  { value: '48.5%', label: 'Attendees with budget influence' },
];

const largestFunnelValue = Math.max(...funnelData.map(({ value }) => value));

export function EventSummaryChart() {
  return (
    <div className="grid gap-8 lg:grid-cols-5">
      <figure
        className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-6 lg:col-span-3"
        aria-labelledby="registration-funnel-title"
      >
        <figcaption id="registration-funnel-title" className="mb-5 text-xs uppercase tracking-widest text-white/55">
          2026 Registration Funnel
        </figcaption>
        <ul className="space-y-5">
          {funnelData.map(({ stage, value }) => (
            <li key={stage}>
              <div className="mb-1.5 flex items-end justify-between gap-4 text-xs sm:text-sm">
                <span className="text-white/70">{stage}</span>
                <span className="font-mono-stat font-semibold text-[#66AAFF]">{value.toLocaleString()}</span>
              </div>
              <div className="h-7 overflow-hidden rounded-md bg-white/[0.05]" aria-hidden="true">
                <div
                  className="h-full rounded-md bg-[#0055FF]"
                  style={{ width: `${Math.round((value / largestFunnelValue) * 100)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-white/55">
          Monday&rsquo;s workshops sold out; Tuesday&rsquo;s sessions ran standing-room-only from the morning
          keynote through the close. Source:{' '}
          <a
            href="https://news.allthingsai.org/p/all-things-ai-2026-event-summary"
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-white/30 underline-offset-2 hover:text-white/60"
          >
            All Things AI 2026 event summary
          </a>
          .
        </p>
      </figure>

      {/* Stat tiles */}
      <div className="lg:col-span-2 grid grid-cols-2 gap-3">
        {statTiles.map((tile) => (
          <div
            key={tile.label}
            className="rounded-xl border border-white/10 bg-white/[0.03] p-4 transition-all duration-200 hover:border-[#66AAFF]/40 hover:bg-[#0055FF]/10"
          >
            <div className="font-mono-stat text-2xl font-bold text-[#66AAFF]">{tile.value}</div>
            <div className="mt-1 text-xs leading-snug text-white/50">{tile.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
