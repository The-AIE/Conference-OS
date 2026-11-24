'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useTransition,
} from 'react';
import { Activity, ExternalLink } from 'lucide-react';
import { FieldHelp } from '@/components/field-help';
import {
  ACTIVITY_CATEGORIES,
  ACTIVITY_CATEGORY_LABELS,
  readHiddenCategoriesFromStorage,
  serializeHiddenCategories,
  writeHiddenCategoriesToStorage,
  type ActivityCategory,
  type ActivityFeedItem,
} from '@/lib/activity-feed';
import { fieldHelpDescribedById } from '@/lib/field-help';
import { useSyncedState } from '@/lib/hooks/use-synced-state';

export interface ActivityFeedClientProps {
  eventName: string;
  eventSlug: string;
  /** Clerk user id (or demo key) for per-organizer filter persistence. */
  organizerKey: string;
  initialHidden: ActivityCategory[];
  initialRows: ActivityFeedItem[];
  pageSize: number;
  hasMore: boolean;
  nextCursor: string | null;
}

function formatWhen(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(d);
  } catch {
    return iso;
  }
}

function actorLabel(item: ActivityFeedItem): string {
  if (item.actorType === 'SYSTEM') return 'System';
  if (item.actorType === 'API_KEY') return 'API key';
  if (item.actorType === 'AGENT') return 'Agent';
  if (item.actorId) return item.actorId.slice(0, 12);
  return 'Organizer';
}

export function ActivityFeedClient({
  eventName,
  eventSlug,
  organizerKey,
  initialHidden,
  initialRows,
  pageSize,
  hasMore,
  nextCursor,
}: ActivityFeedClientProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const filtersId = useId();
  const statusId = useId();
  const hydratedRef = useRef(false);

  const [hidden, setHidden] = useSyncedState<ActivityCategory[]>(initialHidden);


  // Per-organizer persistence: on first mount, if the URL has no hide= param,
  // restore localStorage and replace the URL so the server query matches.
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    const hasHideInUrl = searchParams.has('hide');
    if (hasHideInUrl) {
      writeHiddenCategoriesToStorage(organizerKey, initialHidden);
      return;
    }
    const stored = readHiddenCategoriesFromStorage(organizerKey);
    if (!stored || stored.length === 0) return;
    // localStorage is only readable after hydration, so this one-time restore
    // stays an effect. Setting state here shows the filters at once; the URL
    // replace below makes the server agree on the next render.
    setHidden(stored);
    const params = new URLSearchParams(searchParams.toString());
    params.set('hide', serializeHiddenCategories(stored));
    params.delete('cursor');
    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  }, [
    organizerKey,
    initialHidden,
    pathname,
    router,
    searchParams,
    setHidden,
  ]);

  const applyHidden = useCallback(
    (next: ActivityCategory[]) => {
      setHidden(next);
      writeHiddenCategoriesToStorage(organizerKey, next);
      const params = new URLSearchParams(searchParams.toString());
      const serialized = serializeHiddenCategories(next);
      if (serialized) params.set('hide', serialized);
      else params.delete('hide');
      params.delete('cursor');
      const qs = params.toString();
      startTransition(() => {
        router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
      });
    },
    [organizerKey, pathname, router, searchParams, setHidden]
  );

  const toggleCategory = useCallback(
    (category: ActivityCategory) => {
      const isHidden = hidden.includes(category);
      const next = isHidden
        ? hidden.filter((c) => c !== category)
        : [...hidden, category];
      applyHidden(next);
    },
    [applyHidden, hidden]
  );

  const showAll = useCallback(() => applyHidden([]), [applyHidden]);

  const hideAll = useCallback(
    () => applyHidden([...ACTIVITY_CATEGORIES]),
    [applyHidden]
  );

  const loadMoreHref = useMemo(() => {
    if (!hasMore || !nextCursor) return null;
    const params = new URLSearchParams(searchParams.toString());
    params.set('cursor', nextCursor);
    if (pageSize !== 50) params.set('pageSize', String(pageSize));
    return `${pathname}?${params.toString()}`;
  }, [hasMore, nextCursor, pageSize, pathname, searchParams]);

  const visibleCount = ACTIVITY_CATEGORIES.length - hidden.length;
  const emptyBecauseHidden = visibleCount === 0;
  const emptyFeed = !emptyBecauseHidden && initialRows.length === 0;

  const statusMessage = isPending
    ? 'Updating activity feed…'
    : emptyBecauseHidden
      ? 'All categories are hidden. Show a category to see activity.'
      : emptyFeed
        ? 'No activity yet for the selected categories.'
        : `Showing ${initialRows.length} recent ${
            initialRows.length === 1 ? 'item' : 'items'
          }${hasMore ? ' (more available)' : ''}.`;

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-4xl">
        <header className="mb-6">
          <p className="text-sm text-gray-400">{eventName}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Activity className="h-7 w-7 text-blue-400" aria-hidden={true} />
            <h1 className="text-3xl font-bold">Activity</h1>
            <FieldHelp fieldKey="activity.categories" label="Activity filters" />
          </div>
          <p className="mt-2 max-w-2xl text-gray-400">
            Reverse-chronological feed of registrations, webinars, media,
            sponsors, speakers, and CFP updates for this event. Hide categories
            you do not need — your choices stick for you as the organizer.
          </p>
        </header>

        <section
          className="mb-6 rounded-lg border border-gray-800 bg-gray-950/60 p-4"
          aria-labelledby={filtersId}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id={filtersId} className="text-sm font-semibold text-gray-200">
              Categories
              <span className="sr-only">
                {' '}
                — toggle to hide or show feed categories
              </span>
            </h2>
            <div className="flex gap-2 text-xs">
              <button
                type="button"
                onClick={showAll}
                className="min-h-11 rounded-md px-3 py-1.5 text-gray-300 underline-offset-2 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                Show all
              </button>
              <button
                type="button"
                onClick={hideAll}
                className="min-h-11 rounded-md px-3 py-1.5 text-gray-300 underline-offset-2 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                Hide all
              </button>
            </div>
          </div>

          <div
            role="group"
            aria-labelledby={filtersId}
            aria-describedby={fieldHelpDescribedById('activity.categories')}
            className="flex flex-wrap gap-2"
          >
            {ACTIVITY_CATEGORIES.map((category) => {
              const isVisible = !hidden.includes(category);
              return (
                <button
                  key={category}
                  type="button"
                  aria-pressed={isVisible}
                  onClick={() => toggleCategory(category)}
                  className={`min-h-11 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900 ${
                    isVisible
                      ? 'border-blue-500 bg-blue-600/20 text-blue-100'
                      : 'border-gray-700 bg-gray-900 text-gray-500 line-through decoration-gray-600'
                  }`}
                >
                  <span className="sr-only">
                    {isVisible ? 'Showing' : 'Hidden'} category{' '}
                  </span>
                  {ACTIVITY_CATEGORY_LABELS[category]}
                </button>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-gray-500">
            Pressed chips are visible in the feed. Un-press to hide a category.
          </p>
        </section>

        <div
          id={statusId}
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="mb-4 text-sm text-gray-400"
        >
          {statusMessage}
        </div>

        {emptyBecauseHidden || emptyFeed ? (
          <div
            className="rounded-lg border border-dashed border-gray-700 bg-gray-950/40 px-6 py-12 text-center"
            role="region"
            aria-labelledby={statusId}
          >
            <p className="text-gray-300">
              {emptyBecauseHidden
                ? 'Every category is hidden.'
                : 'Nothing to show yet.'}
            </p>
            <p className="mt-2 text-sm text-gray-500">
              {emptyBecauseHidden
                ? 'Turn a category back on above to resume the feed.'
                : 'Activity appears here when registrations, CFP decisions, sponsor changes, speaker assets, webinar imports, and media events are recorded for this event.'}
            </p>
            {emptyBecauseHidden ? (
              <button
                type="button"
                onClick={showAll}
                className="mt-4 min-h-11 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                Show all categories
              </button>
            ) : null}
          </div>
        ) : (
          <ol className="space-y-2" aria-busy={isPending} aria-describedby={statusId}>
            {initialRows.map((item) => (
              <li
                key={item.id}
                className="rounded-lg border border-gray-800 bg-gray-950/50 px-4 py-3 transition-colors hover:border-gray-700"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <span className="inline-flex rounded-full bg-gray-800 px-2 py-0.5 text-xs font-medium text-gray-200">
                        {item.categoryLabel}
                      </span>
                      <time
                        dateTime={item.createdAt}
                        className="text-xs text-gray-500"
                      >
                        {formatWhen(item.createdAt)}
                      </time>
                    </div>
                    {item.href ? (
                      <Link
                        href={item.href}
                        className="group inline-flex max-w-full items-start gap-1.5 text-base font-medium text-blue-300 underline-offset-2 hover:text-blue-200 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                      >
                        <span className="min-w-0 break-words">{item.summary}</span>
                        <ExternalLink
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-70 group-hover:opacity-100"
                          aria-hidden={true}
                        />
                        <span className="sr-only">
                          {' '}
                          — open related record
                        </span>
                      </Link>
                    ) : (
                      <p className="text-base font-medium text-gray-100">
                        {item.summary}
                      </p>
                    )}
                    <p className="mt-1 text-xs text-gray-500">
                      <span className="font-mono text-gray-600">{item.name}</span>
                      {' · '}
                      {actorLabel(item)}
                    </p>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}

        {loadMoreHref ? (
          <div className="mt-6 flex justify-center">
            <Link
              href={loadMoreHref}
              className="min-h-11 rounded-md border border-gray-700 bg-gray-800 px-5 py-2 text-sm font-medium text-gray-100 hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              rel="next"
            >
              Load older activity
            </Link>
          </div>
        ) : null}

        <p className="mt-8 text-center text-xs text-gray-600">
          Feed for{' '}
          <span className="font-mono text-gray-500">{eventSlug}</span>
          . Powered by DomainEvent rows (write path #789).
        </p>
      </div>
    </div>
  );
}
