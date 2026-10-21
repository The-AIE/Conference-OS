/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The optional site-wide announcement strip, above the public header on every
 * page. Colors come from the preset or the contrast-checked custom pair; text
 * and link are organizer data. The strip is not sticky, so it scrolls away
 * and leaves the header's own sticky behavior alone.
 */

import type { CSSProperties, ReactNode } from 'react';
import Link from 'next/link';
import { resolveAnnouncementColors, type SiteAnnouncementView } from '@/lib/site-announcement';

export function SiteAnnouncementBanner({ announcement }: { announcement: SiteAnnouncementView }) {
  const { headline, message, detail, linkLabel, linkHref, align } = announcement;
  const colors = resolveAnnouncementColors(announcement);
  const style = { backgroundColor: colors.background, color: colors.text, '--announcement-fg': colors.text } as CSSProperties;
  const className = `block px-4 py-2 text-[13px] leading-snug [overflow-wrap:anywhere] sm:text-sm focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-[var(--announcement-fg)] ${
    align === 'LEFT' ? 'text-left' : 'text-center'
  }`;
  const separator = (
    <span aria-hidden="true">·</span>
  );
  const parts: ReactNode[] = [];
  if (headline) parts.push(<span key="headline" className="font-bold">{headline}</span>);
  if (message) parts.push(<span key="message">{message}</span>);
  if (detail) parts.push(<span key="detail" className="sm:whitespace-nowrap">{detail}</span>);
  const content = (
    <>
      {parts.flatMap((part, index) => (index === 0 ? [part] : [' ', <span key={`sep-${index}`}>{separator}</span>, ' ', part]))}
      {linkHref && linkLabel ? (
        <span className="ml-1 font-semibold underline sm:whitespace-nowrap underline-offset-2">{linkLabel} →</span>
      ) : null}
    </>
  );

  return (
    <div data-testid="site-announcement" role="region" aria-label="Announcement" style={style}>
      {linkHref && linkLabel ? (
        linkHref.startsWith('/') ? (
          <Link href={linkHref} className={className}>
            {content}
          </Link>
        ) : (
          <a href={linkHref} className={className} target="_blank" rel="noopener noreferrer">
            {content}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )
      ) : (
        <p className={className}>{content}</p>
      )}
    </div>
  );
}
