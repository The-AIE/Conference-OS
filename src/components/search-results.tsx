/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import type { SearchResponse } from '@/lib/search';
import { MIN_SEARCH_QUERY_LENGTH } from '@/lib/search';

interface SearchResultsProps {
  results: SearchResponse;
  emptyHint?: string;
  variant?: 'public' | 'organizer';
}

/**
 * Grouped search results with an accessible live region announcing count.
 */
export function SearchResults({
  results,
  emptyHint = 'Try a different keyword or check the spelling.',
  variant = 'public',
}: SearchResultsProps) {
  const { query, total, groups } = results;
  const isOrganizer = variant === 'organizer';

  const titleClass = isOrganizer
    ? 'text-2xl font-bold text-white'
    : 'text-2xl font-bold text-gray-900';
  const mutedClass = isOrganizer ? 'text-gray-400' : 'text-gray-600';
  const groupTitleClass = isOrganizer
    ? 'text-sm font-semibold uppercase tracking-wide text-gray-400'
    : 'text-sm font-semibold uppercase tracking-wide text-gray-500';
  const itemClass = isOrganizer
    ? 'block rounded-lg border border-gray-700 bg-gray-800/60 px-4 py-3 transition-colors hover:border-blue-500/50 hover:bg-gray-800'
    : 'block rounded-lg border border-gray-200 bg-white px-4 py-3 shadow-sm transition-colors hover:border-blue-300 hover:shadow';
  const itemTitleClass = isOrganizer
    ? 'font-medium text-white'
    : 'font-medium text-gray-900';
  const itemSubClass = isOrganizer ? 'mt-0.5 text-sm text-gray-400' : 'mt-0.5 text-sm text-gray-500';

  if (!query || query.length < MIN_SEARCH_QUERY_LENGTH) {
    return (
      <div>
        <h1 className={titleClass}>Search</h1>
        <p className={`mt-2 ${mutedClass}`}>
          Enter at least {MIN_SEARCH_QUERY_LENGTH} characters to search.
        </p>
      </div>
    );
  }

  return (
    <div>
      <h1 className={titleClass}>
        Search results
        {query ? (
          <>
            {' '}
            for <span className="font-semibold">&ldquo;{query}&rdquo;</span>
          </>
        ) : null}
      </h1>

      <p
        className={`mt-2 ${mutedClass}`}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {total === 0
          ? `No results for “${query}”.`
          : `${total} result${total === 1 ? '' : 's'} found.`}
      </p>

      {total === 0 ? (
        <p className={`mt-4 ${mutedClass}`}>{emptyHint}</p>
      ) : (
        <div className="mt-8 space-y-8">
          {groups.map((group) => (
            <section
              key={group.type}
              aria-labelledby={`search-group-${group.type}`}
            >
              <h2
                id={`search-group-${group.type}`}
                className={groupTitleClass}
              >
                {group.label}
                <span className="ml-2 font-normal normal-case tracking-normal">
                  ({group.items.length})
                </span>
              </h2>
              <ul className="mt-3 space-y-2">
                {group.items.map((item) => (
                  <li key={`${group.type}-${item.id}`}>
                    <Link href={item.href} className={itemClass}>
                      <span className={itemTitleClass}>{item.title}</span>
                      {item.subtitle ? (
                        <span className={`block ${itemSubClass}`}>
                          {item.subtitle}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
