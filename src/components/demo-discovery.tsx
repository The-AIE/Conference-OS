'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Calendar, Eye, LayoutDashboard, X } from 'lucide-react';
import { format } from 'date-fns';
import {
  DEMO_ROLE_STORAGE_KEY,
  getDemoOrganizerNav,
  parseDemoRole,
} from '@/lib/demo-mode';

export interface DemoEventSummary {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  startDate: string;
  endDate: string;
}

interface DemoDiscoveryProps {
  events: DemoEventSummary[];
}

export function DemoDiscovery({ events }: DemoDiscoveryProps) {
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="relative max-w-2xl w-full rounded-2xl border border-blue-500/30 bg-space-900 p-8 shadow-2xl">
        <button
          onClick={() => setDismissed(true)}
          className="absolute top-4 right-4 text-gray-500 hover:text-white transition-colors"
          aria-label="Close demo discovery"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex items-center gap-2 mb-4">
          <Eye className="h-5 w-5 text-blue-400" />
          <h2 className="text-2xl font-bold text-white">Demo Mode</h2>
        </div>

        <p className="text-sm text-gray-400 mb-6">
          Preview the ConferenceOS experience as any event role. This is a
          read-only persona simulation — it never grants authentication, access,
          or the ability to modify data.
        </p>

        <div className="space-y-3">
          {events.length === 0 ? (
            <p className="rounded-lg border border-gray-700 bg-gray-800/50 p-4 text-sm text-gray-300">
              No events are currently available in Demo Mode. An event owner or
              admin can enable one from its event settings.
            </p>
          ) : events.map((event) => (
            <div
              key={event.id}
              className="rounded-lg border border-gray-700 bg-gray-800/50 p-4"
            >
              <Link
                href={`/events/${event.slug}?demo=attendee`}
                className="block transition-all hover:opacity-90"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-lg font-semibold text-white">{event.name}</h3>
                    {event.description && (
                      <p className="text-sm text-gray-400 mt-1 line-clamp-2">
                        {event.description}
                      </p>
                    )}
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/15 px-2.5 py-0.5 text-xs font-medium text-blue-300">
                    <Eye className="h-3 w-3" />
                    Demo
                  </span>
                </div>
                <div className="mt-3 flex items-center gap-2 text-sm text-gray-500">
                  <Calendar className="h-4 w-4" />
                  {format(new Date(event.startDate), 'MMM d')} – {format(new Date(event.endDate), 'MMM d, yyyy')}
                </div>
              </Link>

              <div className="mt-4 border-t border-gray-700/80 pt-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">
                  <LayoutDashboard className="h-3.5 w-3.5 text-blue-400" aria-hidden={true} />
                  Organizer view
                  <span className="font-normal normal-case tracking-normal text-gray-500">
                    (read only)
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Link
                    href={`/organizer/events/${event.slug}`}
                    className="inline-flex items-center gap-1 rounded-md bg-blue-500 px-2.5 py-1 text-xs font-bold text-white transition-colors hover:bg-blue-400"
                  >
                    <LayoutDashboard className="h-3.5 w-3.5" aria-hidden={true} />
                    Open Admin Panel →
                  </Link>
                  {getDemoOrganizerNav(event.slug).map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className="rounded-md border border-gray-600 bg-gray-900/60 px-2.5 py-1 text-xs font-medium text-gray-200 transition-colors hover:border-blue-500/50 hover:text-white"
                    >
                      {item.label}
                    </Link>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>

        <p className="mt-6 text-xs text-gray-500 border-t border-gray-800 pt-4">
          Selecting an event will open a role selector. Your demo role is stored
          in this browser tab only — it is never sent to the server as
          authentication, never stored in a cookie, and never modifies your
          real account or session.
        </p>
      </div>
    </div>
  );
}

/**
 * Sticky high-contrast demo role bar — shown site-wide on demoMode events
 * (public event layout + organizer event layout). Role is read from the
 * optional server prop, then `?demo=` URL, then localStorage.
 */
export function DemoRoleSelector({
  eventSlug,
  currentRole: currentRoleProp,
}: {
  eventSlug: string;
  /** Optional server-parsed role; when omitted, client reads URL/localStorage. */
  currentRole?: string | null;
}) {
  const roles = [
    { value: 'attendee', label: 'Attendee' },
    { value: 'speaker', label: 'Speaker' },
    { value: 'sponsor', label: 'Sponsor' },
    { value: 'reviewer', label: 'Reviewer' },
    { value: 'promoter', label: 'Promoter' },
  ];
  const organizerNav = getDemoOrganizerNav(eventSlug);
  const [currentRole, setCurrentRole] = useState<string | null>(
    currentRoleProp ?? null
  );

  useEffect(() => {
    if (currentRoleProp !== undefined && currentRoleProp !== null) {
      setCurrentRole(currentRoleProp);
      return;
    }
    if (typeof window === 'undefined') return;
    const fromUrl = parseDemoRole(
      new URLSearchParams(window.location.search).get('demo')
    );
    if (fromUrl) {
      setCurrentRole(fromUrl);
      return;
    }
    if (currentRoleProp === null) {
      setCurrentRole(null);
      return;
    }
    setCurrentRole(
      parseDemoRole(window.localStorage.getItem(DEMO_ROLE_STORAGE_KEY))
    );
  }, [currentRoleProp]);

  const handleRoleChange = (role: string) => {
    if (typeof window !== 'undefined') {
      if (role) {
        window.localStorage.setItem(DEMO_ROLE_STORAGE_KEY, role);
      } else {
        window.localStorage.removeItem(DEMO_ROLE_STORAGE_KEY);
      }
      // Update URL to reflect the demo role
      const url = new URL(window.location.href);
      if (role) {
        url.searchParams.set('demo', role);
      } else {
        url.searchParams.delete('demo');
      }
      window.location.href = url.toString();
    }
  };

  return (
    <div
      className="sticky top-0 z-50 border-b border-orange-800 bg-orange-600 text-white shadow-sm"
      role="region"
      aria-label="Demo Mode"
    >
      <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Eye className="h-4 w-4 text-white" aria-hidden={true} />
            <span className="text-sm font-semibold text-white">Demo Mode</span>
          </div>
          <span className="text-sm text-white/80" aria-hidden={true}>
            |
          </span>
          {currentRole && (
            <span className="text-sm text-white">
              Viewing as:{' '}
              <strong className="capitalize text-white">{currentRole}</strong>{' '}
              (read-only)
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label htmlFor="demo-role" className="text-sm text-white">
              Preview as:
            </label>
            <select
              id="demo-role"
              value={currentRole || ''}
              onChange={(e) => handleRoleChange(e.target.value)}
              className="rounded-md border border-white/50 bg-orange-900 px-3 py-1.5 text-sm text-white focus:border-white focus:outline-none focus:ring-2 focus:ring-white/60"
            >
              <option value="" className="bg-gray-900 text-gray-100">
                Choose a role…
              </option>
              {roles.map((r) => (
                <option
                  key={r.value}
                  value={r.value}
                  className="bg-gray-900 text-gray-100"
                >
                  {r.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => handleRoleChange('')}
              className="text-sm font-medium text-white underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 rounded"
              title="Exit demo role preview"
            >
              Exit
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-white/25 pt-2">
          <span className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-white">
            <LayoutDashboard className="h-3.5 w-3.5" aria-hidden={true} />
            Organizer view
          </span>
          <Link
            href={`/organizer/events/${eventSlug}`}
            className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-0.5 text-xs font-bold text-orange-900 transition-colors hover:bg-orange-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <LayoutDashboard className="h-3.5 w-3.5" aria-hidden={true} />
            Open Admin Panel →
          </Link>
          {organizerNav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-md border border-white/50 bg-orange-900/40 px-2 py-0.5 text-xs font-medium text-white transition-colors hover:bg-orange-900/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              {item.label}
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
