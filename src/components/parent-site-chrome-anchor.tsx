/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactNode } from 'react';
import Link from 'next/link';
import type { ChromeLink } from '@/lib/site-chrome-config';

/**
 * The parent mark links to `parentSiteUrl` in the same tab. The destination
 * is tenant config, so this is a plain anchor rather than an in-app route.
 */
export function ParentSiteHomeLink({
  href,
  label,
  className,
  children,
}: {
  href: string;
  label: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <a href={href} aria-label={label} className={className}>
      {children}
    </a>
  );
}

/** A site path renders as an in-app link. https and mailto stay plain anchors. */
export function ParentSiteChromeLink({
  link,
  className,
  onClick,
  current,
  children,
}: {
  link: ChromeLink;
  className?: string;
  onClick?: () => void;
  current?: boolean;
  children?: ReactNode;
}) {
  const content = children ?? link.label;
  if (link.newTab) {
    return (
      <a href={link.href} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick}>
        {content}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  if (link.href.startsWith('/')) {
    return (
      <Link href={link.href} className={className} onClick={onClick} aria-current={current ? 'page' : undefined}>
        {content}
      </Link>
    );
  }
  return (
    <a href={link.href} className={className} onClick={onClick}>
      {content}
    </a>
  );
}
