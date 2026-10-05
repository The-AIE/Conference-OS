/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactNode } from 'react';
import Link from 'next/link';
import type { AtaiChromeLink } from '@/lib/atai-site-chrome';

/** A local route renders as a Next link; anything else as a plain anchor. */
export function AtaiChromeAnchor({
  link,
  className,
  onClick,
  current,
  children,
}: {
  link: AtaiChromeLink;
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
