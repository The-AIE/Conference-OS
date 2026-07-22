/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { HelpTocEntry } from '@/lib/contextual-help';

export interface HelpTableOfContentsProps {
  entries: readonly HelpTocEntry[];
  /** When set, links are `{baseHref}#{id}`; otherwise in-page `#{id}`. */
  baseHref?: string;
  /**
   * Heading levels to include. Defaults to h2 + h3 (skip the document title).
   */
  levels?: readonly number[];
  label?: string;
  className?: string;
}

/**
 * Browsable table of contents for a help guide. Anchors match `HelpDocument`
 * heading ids produced by `helpHeadingId`.
 */
export function HelpTableOfContents({
  entries,
  baseHref,
  levels = [2, 3],
  label = 'On this page',
  className,
}: HelpTableOfContentsProps) {
  const levelSet = new Set(levels);
  const items = entries.filter((entry) => levelSet.has(entry.level));
  if (items.length === 0) return null;

  return (
    <nav
      aria-label={label}
      className={['rounded-xl border bg-card/60 p-4', className].filter(Boolean).join(' ')}
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <ol className="mt-3 space-y-2 text-sm">
        {items.map((entry) => {
          const href = baseHref ? `${baseHref}#${entry.id}` : `#${entry.id}`;
          return (
            <li
              key={`${entry.level}-${entry.id}`}
              className={entry.level >= 3 ? 'pl-3' : undefined}
            >
              <a
                href={href}
                className="text-muted-foreground transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {entry.title}
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
