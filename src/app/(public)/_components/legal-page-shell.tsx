/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReactNode } from 'react';

const DEFAULT_LAST_UPDATED = '2026-07-26';

export interface LegalPageShellProps {
  title: string;
  /** ISO date string shown as "Last updated". Defaults to 2026-07-26. */
  lastUpdated?: string;
  /**
   * When true (default), show the template notice and placeholder legend.
   * Must be false for published install-specific documents (#1108) so a
   * customer site never emits "this is a template" language.
   */
  showTemplateNotice?: boolean;
  /**
   * Organizer-configured legal entity name (Organization.legalEntityName).
   * When set, the template notice names the entity instead of showing the
   * literal [ORGANISATION NAME] placeholder — keeps the banner consistent
   * with the body template, which substitutes the same value.
   */
  legalEntityName?: string | null;
  children: ReactNode;
}

/**
 * Shared chrome for platform legal / policy pages.
 * Dark space palette, readable measure (~70ch), optional template notice.
 */
export function LegalPageShell({
  title,
  lastUpdated = DEFAULT_LAST_UPDATED,
  showTemplateNotice = true,
  legalEntityName,
  children,
}: LegalPageShellProps) {
  const formattedDate = formatLastUpdated(lastUpdated);
  const noticeEntityName = legalEntityName?.trim() || '[ORGANISATION NAME]';

  return (
    <div className="ata-theme min-h-full bg-space-900 text-white">
      <div className="mx-auto max-w-[70ch] px-4 py-12 sm:px-6 sm:py-16 lg:py-20">
        {showTemplateNotice ? (
          <div
            role="note"
            className="mb-10 rounded-lg border border-rocket-400/40 bg-rocket-400/10 px-4 py-4 sm:px-5 sm:py-5"
          >
            <p className="text-sm font-semibold tracking-wide text-rocket-300">
              Template — not legal advice
            </p>
            <p className="mt-2 text-sm leading-relaxed text-white/80">
              This page is a starter template for a conference platform. It must be
              reviewed and adapted by qualified counsel for {noticeEntityName}{' '}
              before the site goes live. It does not constitute legal advice and
              should not be treated as a finished, enforceable legal document.
            </p>
          </div>
        ) : null}

        <header className="mb-10 border-b border-white/10 pb-8">
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
            {title}
          </h1>
          <p className="mt-3 text-sm text-white/55">
            Last updated:{' '}
            <time dateTime={lastUpdated}>{formattedDate}</time>
          </p>
          {showTemplateNotice ? (
            <p className="mt-2 text-sm text-white/55">
              Operator placeholders appear as{' '}
              <code className="rounded bg-white/10 px-1.5 py-0.5 text-[0.85em] text-[#66aaff]">
                [LIKE THIS]
              </code>
              . Replace them before launch.
            </p>
          ) : null}
        </header>

        <article
          className={[
            'space-y-6 text-base leading-relaxed text-white/75',
            '[&_h2]:mt-12 [&_h2]:mb-3 [&_h2]:scroll-mt-24 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-white',
            '[&_h2:first-child]:mt-0',
            '[&_h3]:mt-8 [&_h3]:mb-2 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-white/95',
            '[&_p]:max-w-none',
            '[&_ul]:my-3 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5',
            '[&_ol]:my-3 [&_ol]:list-decimal [&_ol]:space-y-2 [&_ol]:pl-5',
            '[&_li]:pl-1',
            '[&_a]:text-[#66aaff] [&_a]:underline-offset-2 hover:[&_a]:underline',
            '[&_strong]:font-semibold [&_strong]:text-white/90',
            '[&_code]:rounded [&_code]:bg-white/10 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-[0.9em] [&_code]:text-[#66aaff]',
          ].join(' ')}
        >
          {children}
        </article>
      </div>
    </div>
  );
}

function formatLastUpdated(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const [, y, m, d] = match;
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const monthIndex = Number(m) - 1;
  const monthName = months[monthIndex];
  if (!monthName) return isoDate;
  return `${monthName} ${Number(d)}, ${y}`;
}
