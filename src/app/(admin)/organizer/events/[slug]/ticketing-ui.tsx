/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import type { RegistrationStatus } from '@prisma/client';
import { ArrowDown, ArrowUp } from 'lucide-react';

type TicketingDestination = 'tickets' | 'registrations' | 'discount-codes';

export function TicketingNav({
  slug,
  active,
}: {
  slug: string;
  active: TicketingDestination;
}) {
  const links: Array<{
    key: TicketingDestination;
    label: string;
    href: string;
  }> = [
    {
      key: 'tickets',
      label: 'Tickets',
      href: `/organizer/events/${slug}/tickets`,
    },
    {
      key: 'registrations',
      label: 'Registrations',
      href: `/organizer/events/${slug}/registrations`,
    },
    {
      key: 'discount-codes',
      label: 'Discount codes',
      href: `/organizer/events/${slug}/discount-codes`,
    },
  ];

  return (
    <nav aria-label="Ticketing sections" className="mb-8 border-b border-gray-700">
      <div className="flex gap-1 overflow-x-auto">
        {links.map((link) => (
          <Link
            key={link.key}
            href={link.href}
            aria-current={active === link.key ? 'page' : undefined}
            className={`whitespace-nowrap border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
              active === link.key
                ? 'border-blue-400 text-white'
                : 'border-transparent text-gray-400 hover:border-gray-500 hover:text-white'
            }`}
          >
            {link.label}
          </Link>
        ))}
      </div>
    </nav>
  );
}

export function formatCurrency(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(cents / 100);
}

export function RegistrationStatusBadge({
  status,
}: {
  status: RegistrationStatus;
}) {
  const classes: Record<RegistrationStatus, string> = {
    PENDING: 'bg-yellow-900 text-yellow-200',
    GROUP_RESERVED: 'bg-purple-900 text-purple-200',
    CONFIRMED: 'bg-green-900 text-green-200',
    CANCELLED: 'bg-red-900 text-red-200',
    CHECKED_IN: 'bg-blue-900 text-blue-200',
    DISPUTED: 'bg-orange-900 text-orange-200',
  };

  return (
    <span className={`rounded px-2 py-1 text-xs ${classes[status]}`}>
      {status.replaceAll('_', ' ')}
    </span>
  );
}

function queryHref(
  basePath: string,
  query: Record<string, string | number | undefined>,
  changes: Record<string, string | number | undefined>
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...query, ...changes })) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `${basePath}?${serialized}` : basePath;
}

export function SortableHeader({
  label,
  field,
  currentSort,
  currentDirection,
  basePath,
  query,
  className = '',
}: {
  label: string;
  field: string;
  currentSort: string;
  currentDirection: 'asc' | 'desc';
  basePath: string;
  query: Record<string, string | number | undefined>;
  className?: string;
}) {
  const isActive = currentSort === field;
  const direction =
    isActive && currentDirection === 'asc' ? 'desc' : 'asc';

  return (
    <th className={`px-4 py-3 text-left font-semibold ${className}`}>
      <Link
        href={queryHref(basePath, query, {
          sort: field,
          direction,
          page: 1,
          // empty string clears keyset cursor (queryHref omits '')
          cursor: '',
        })}
        className="inline-flex items-center gap-1 hover:text-blue-300"
      >
        {label}
        {isActive &&
          (currentDirection === 'asc' ? (
            <ArrowUp aria-label="ascending" size={14} />
          ) : (
            <ArrowDown aria-label="descending" size={14} />
          ))}
      </Link>
    </th>
  );
}

export function Pagination({
  page,
  totalPages,
  total,
  itemLabel,
  basePath,
  query,
  /** When set, Next uses keyset cursor instead of page+1 (registrations). */
  nextCursor,
  hasMore,
}: {
  page: number;
  totalPages: number;
  total: number;
  itemLabel: string;
  basePath: string;
  query: Record<string, string | number | undefined>;
  nextCursor?: string | null;
  hasMore?: boolean;
}) {
  const cursorMode = nextCursor !== undefined;
  const showNext = cursorMode
    ? Boolean(hasMore && nextCursor)
    : page < totalPages;
  const showPrev = cursorMode
    ? Boolean(query.cursor)
    : page > 1;

  return (
    <div className="mt-5 flex flex-wrap items-center justify-between gap-4 text-sm text-gray-400">
      <p>
        {total.toLocaleString()} {itemLabel}
        {cursorMode && hasMore ? ' · more available' : ''}
      </p>
      <div className="flex items-center gap-3">
        {showPrev ? (
          <Link
            className="rounded border border-gray-600 px-3 py-2 text-white hover:bg-gray-800"
            href={
              cursorMode
                ? queryHref(basePath, query, {
                    cursor: '',
                    page: 1,
                  })
                : queryHref(basePath, query, { page: page - 1 })
            }
          >
            {cursorMode ? 'First' : 'Previous'}
          </Link>
        ) : (
          <span className="rounded border border-gray-800 px-3 py-2 text-gray-600">
            {cursorMode ? 'First' : 'Previous'}
          </span>
        )}
        <span>
          {cursorMode
            ? hasMore
              ? `Showing ${page > 1 ? 'next' : 'first'} page`
              : total === 0
                ? 'Empty'
                : 'End of list'
            : `Page ${page} of ${totalPages}`}
        </span>
        {showNext ? (
          <Link
            className="rounded border border-gray-600 px-3 py-2 text-white hover:bg-gray-800"
            href={
              cursorMode
                ? queryHref(basePath, query, {
                    cursor: nextCursor ?? undefined,
                    page: page + 1,
                  })
                : queryHref(basePath, query, { page: page + 1 })
            }
          >
            Next
          </Link>
        ) : (
          <span className="rounded border border-gray-800 px-3 py-2 text-gray-600">
            Next
          </span>
        )}
      </div>
    </div>
  );
}
