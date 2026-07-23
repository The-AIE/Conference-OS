'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Check, Copy, Link2, Users } from 'lucide-react';

export type ReferralStatsCardProps = {
  totalClicks: number;
  totalConversions: number;
  referSignupKarma: number;
  shareContentKarma: number;
  links: Array<{
    id: string;
    code: string;
    channel: string | null;
    clicks: number;
    conversions: number;
    /** Absolute share URL when origin is known. */
    url: string;
  }>;
};

/**
 * Profile dashboard: personal referral links + click/conversion/karma stats.
 */
export function ReferralStatsCard({
  totalClicks,
  totalConversions,
  referSignupKarma,
  shareContentKarma,
  links,
}: ReferralStatsCardProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copy = async (url: string, id: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <section
      aria-labelledby="profile-referrals-heading"
      className="mt-8 rounded-lg border border-gray-200 bg-gray-50 p-4"
    >
      <h2
        id="profile-referrals-heading"
        className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-gray-900"
      >
        <Users className="h-4 w-4 text-[#0055FF]" aria-hidden="true" />
        Referrals &amp; shares
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        Share an event with your personal link. Friends who register earn you
        referral karma. Social share buttons also track your link.
      </p>

      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Clicks" value={totalClicks} />
        <Stat label="Signups" value={totalConversions} />
        <Stat label="Referral karma" value={referSignupKarma} />
        <Stat label="Share karma" value={shareContentKarma} />
      </dl>

      {links.length === 0 ? (
        <p className="mt-4 text-sm text-gray-600">
          No referral links yet. Open an event page, hit Share or Copy link
          while signed in, and your stats will show up here.
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {links.map((link) => (
            <li
              key={link.id}
              className="flex flex-col gap-2 rounded-md border border-gray-200 bg-white p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-900">
                  <code className="rounded bg-gray-100 px-1.5 py-0.5 text-xs">
                    {link.code}
                  </code>
                  {link.channel ? (
                    <span className="ml-2 text-xs font-normal text-gray-500">
                      via {link.channel}
                    </span>
                  ) : null}
                </p>
                <p className="mt-1 truncate text-xs text-gray-500" title={link.url}>
                  <Link2
                    className="mr-1 inline h-3 w-3 align-text-bottom"
                    aria-hidden="true"
                  />
                  {link.url}
                </p>
                <p className="mt-1 text-xs text-gray-500">
                  {link.clicks} click{link.clicks === 1 ? '' : 's'} ·{' '}
                  {link.conversions} conversion
                  {link.conversions === 1 ? '' : 's'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void copy(link.url, link.id)}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
              >
                {copiedId === link.id ? (
                  <>
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy link
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-gray-200 bg-white px-3 py-2">
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="mt-0.5 text-xl font-bold tabular-nums text-gray-900">
        {value}
      </dd>
    </div>
  );
}
