/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactNode } from 'react';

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
