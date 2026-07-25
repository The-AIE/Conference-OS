'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  eventPathCandidates,
  eventSlugFromPath,
  ROOT_PATH_CANDIDATES,
  suggestPaths,
  type PathSuggestion,
} from '@/lib/not-found-suggestions';

function SuggestionsList({ items }: { items: PathSuggestion[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-6 text-left">
      <p className="mb-2 text-sm font-medium text-muted-foreground">
        Did you mean…
      </p>
      <ul className="space-y-1.5">
        {items.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              className="block rounded-md border border-border bg-card px-3 py-2 text-sm font-medium transition-colors hover:border-primary/50 hover:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <span>{item.label}</span>
              <span className="ml-2 font-mono text-xs text-muted-foreground">
                {item.href}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Client fuzzy suggestions from the current pathname (root scope).
 */
export function RootNotFoundSuggestions({
  liveEvents = [],
}: {
  liveEvents?: Array<{ slug: string; name: string }>;
}) {
  const pathname = usePathname() ?? '/';
  const candidates = [
    ...ROOT_PATH_CANDIDATES,
    ...liveEvents.map((e) => ({
      path: `/events/${e.slug}`,
      label: e.name,
    })),
  ];
  const items = suggestPaths(pathname, candidates, { limit: 5 });
  return <SuggestionsList items={items} />;
}

/**
 * Client fuzzy suggestions for event-scoped 404s.
 */
export function EventNotFoundSuggestions() {
  const pathname = usePathname() ?? '/';
  const slug = eventSlugFromPath(pathname);
  const base = slug ? `/events/${slug}` : '/events';
  const candidates = [
    ...eventPathCandidates(base),
    ...ROOT_PATH_CANDIDATES,
  ];
  const items = suggestPaths(pathname, candidates, { limit: 6, minScore: 0.22 });
  return <SuggestionsList items={items} />;
}
