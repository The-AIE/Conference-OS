/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

/*
 * EventSummaryChart: interactive recap of the All Things AI 2026 conference.
 * Real figures, sourced from the official event-summary recap:
 * https://news.allthingsai.org/p/all-things-ai-2026-event-summary
 * Not placeholder/sample numbers — do not adjust without updating the source.
 */

import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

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

function CustomTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: { stage: string; value: number } }> }) {
  if (!active || !payload?.length) return null;
  const { stage, value } = payload[0].payload;
  return (
    <div className="rounded-lg border border-white/10 bg-[#0B1426] px-4 py-2.5 shadow-xl">
      <p className="font-mono-stat text-lg font-bold text-[#66AAFF]">{value.toLocaleString()}</p>
      <p className="text-xs text-white/50">{stage}</p>
    </div>
  );
}

export function EventSummaryChart() {
  return (
    <div className="grid gap-8 lg:grid-cols-5">
      {/* Funnel chart */}
      <div className="lg:col-span-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-6">
        <p className="mb-4 text-xs uppercase tracking-widest text-white/55">2026 Registration Funnel</p>
        <ResponsiveContainer width="100%" height={280}>
          <BarChart data={funnelData} layout="vertical" margin={{ top: 0, right: 24, left: 0, bottom: 0 }}>
            <CartesianGrid horizontal={false} stroke="rgba(255,255,255,0.06)" />
            <XAxis type="number" tick={{ fill: 'rgba(255,255,255,0.4)', fontSize: 12 }} axisLine={false} tickLine={false} />
            <YAxis
              type="category"
              dataKey="stage"
              width={150}
              tick={{ fill: 'rgba(255,255,255,0.7)', fontSize: 12 }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip cursor={{ fill: 'rgba(255,255,255,0.04)' }} content={<CustomTooltip />} />
            <Bar dataKey="value" radius={[0, 6, 6, 0]} maxBarSize={28} fill="#0055FF" />
          </BarChart>
        </ResponsiveContainer>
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
      </div>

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
