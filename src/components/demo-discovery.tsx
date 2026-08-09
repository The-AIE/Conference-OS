'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Calendar, Eye, LayoutDashboard, Loader2, X } from 'lucide-react';
import { format } from 'date-fns';
import {
  DEMO_EVENT_SLUG_COOKIE,
  DEMO_ROLES,
  DEMO_ROLE_LABELS,
  DEMO_ROLE_STORAGE_KEY,
  DEMO_SESSION_COOKIE,
  clearDemoSessionClient,
  getDemoDefaultProfileHref,
  getDemoDefaultProfileLinks,
  getDemoOrganizerNav,
  isDemoSessionCookieActive,
  isSafeDemoPreviewNextPath,
  parseDemoEventSlugCookie,
  parseDemoRole,
  setDemoSessionClient,
  shouldSuppressSitewideDemoBar,
  type DemoRole,
} from '@/lib/demo-mode';

function readDemoCookieClient(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    return match[1] ?? null;
  }
}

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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="demo-discovery-title"
        className="relative max-w-2xl w-full rounded-2xl border border-blue-500/30 bg-space-900 p-8 shadow-2xl"
      >
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="absolute top-4 right-4 text-gray-500 hover:text-white transition-colors"
          aria-label="Close demo discovery"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-2 mb-4">
          <Eye className="h-5 w-5 text-blue-400" aria-hidden="true" />
          <h2 id="demo-discovery-title" className="text-2xl font-bold text-white">
            Demo Mode
          </h2>
        </div>

        <p className="text-sm text-gray-400 mb-6">
          Preview the ConferenceOS experience as any event role. This is a
          read-only persona simulation — it never grants authentication, access,
          or the ability to modify data.
        </p>

        <div className="space-y-3">
          {events.length === 0 ? (
            <p className="rounded-lg border border-gray-700 bg-gray-800/50 p-4 text-sm text-gray-300">
              No events are currently available in Demo Mode. A platform admin
              can enable one from Site Administration → Demo Mode.
            </p>
          ) : events.map((event) => (
            <div
              key={event.id}
              className="rounded-lg border border-gray-700 bg-gray-800/50 p-4"
            >
              <Link
                href={getDemoDefaultProfileHref('attendee', event.slug)}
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
                  Default profiles
                  <span className="font-normal normal-case tracking-normal text-gray-500">
                    (read only · one click per persona)
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {getDemoDefaultProfileLinks(event.slug).map((link) => (
                    <Link
                      key={link.role}
                      href={link.href}
                      onClick={() => setDemoSessionClient(event.slug)}
                      className={
                        link.role === 'organizer'
                          ? 'inline-flex items-center gap-1 rounded-md bg-blue-500 px-2.5 py-1 text-xs font-bold text-white transition-colors hover:bg-blue-400'
                          : 'rounded-md border border-gray-600 bg-gray-900/60 px-2.5 py-1 text-xs font-medium text-gray-200 transition-colors hover:border-blue-500/50 hover:text-white'
                      }
                      data-demo-default-profile={link.role}
                    >
                      {link.role === 'organizer' ? (
                        <LayoutDashboard className="h-3.5 w-3.5" aria-hidden={true} />
                      ) : null}
                      {link.label}
                    </Link>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>

        <p className="mt-6 text-xs text-gray-500 border-t border-gray-800 pt-4">
          Selecting an event will open a role selector. Your demo role is stored
          in this browser only for UI preview — it is never used as
          authentication and never modifies your real account. A short-lived
          UI-only cookie keeps the orange Demo Mode indicator visible while you
          navigate the site.
        </p>
      </div>
    </div>
  );
}

/**
 * Shared explicit demo-preview cookie opt-in (#387 / #1068).
 *
 * UI-only `cos-demo-session` — never auth, never auto-activates on mere
 * `Event.demoMode`. All discovery + deep-link surfaces must call this (or
 * `activateDemoPreviewSession` which wraps it) rather than forking cookie
 * writes.
 */
export function setDemoPreviewSessionCookie(eventSlug: string): void {
  setDemoSessionClient(eventSlug);
}

/**
 * Cookie opt-in + hard navigate for deep-link interstitial destinations
 * (#1068). Path must pass open-redirect defense (`isSafeDemoPreviewNextPath`);
 * unsafe paths fall back to the event's organizer root.
 */
export function activateDemoPreviewSession(
  eventSlug: string,
  nextPath: string
): void {
  setDemoPreviewSessionCookie(eventSlug);
  if (typeof window === 'undefined') return;
  const safe =
    isSafeDemoPreviewNextPath(nextPath, eventSlug) && nextPath.startsWith('/')
      ? nextPath
      : `/organizer/events/${eventSlug}`;
  window.location.assign(safe);
}

/**
 * Click-through control for the public `/demo-preview` interstitial (#1068).
 * Lives here so deep links reuse the same opt-in entry point as discovery
 * rather than forking cookie-set + navigate logic.
 */
export function DemoPreviewContinueButton({
  eventSlug,
  eventName,
  nextPath,
}: {
  eventSlug: string;
  eventName: string;
  nextPath: string;
}) {
  const [pending, setPending] = useState(false);

  const continueToDemo = () => {
    setPending(true);
    activateDemoPreviewSession(eventSlug, nextPath);
  };

  return (
    <div className="mt-8 space-y-3" data-demo-preview-continue="true">
      <button
        type="button"
        onClick={continueToDemo}
        disabled={pending}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-3 text-sm font-semibold text-gray-950 hover:bg-amber-400 disabled:opacity-60"
      >
        {pending ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} />
        ) : (
          <Eye className="h-4 w-4" aria-hidden={true} />
        )}
        Continue to read-only demo
      </button>
      <p className="text-center text-xs text-gray-500">
        Opens the organizer tools for{' '}
        <span className="text-gray-300">{eventName}</span> (sample data only).
      </p>
    </div>
  );
}

/**
 * Compact opt-in for demoMode events when the visitor has NOT entered an
 * explicit demo-preview session. Keeps the default public attendee view
 * clean — no organizer chrome, no auto cookie (#387).
 */
export function DemoOptInBanner({ eventSlug }: { eventSlug: string }) {
  const handleExplore = () => {
    setDemoPreviewSessionCookie(eventSlug);
    const url = new URL(window.location.href);
    if (!url.searchParams.get('demo')) {
      url.searchParams.set('demo', 'attendee');
    }
    // Public attendee pages are outside isSafeDemoPreviewNextPath (organizer
    // deep-link destinations only) — stay on the current public URL.
    window.location.href = url.toString();
  };

  return (
    <div
      className="border-b border-orange-200 bg-orange-50 text-orange-950"
      role="region"
      aria-label="Demo event notice"
      data-demo-opt-in="true"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-2">
        <Eye className="h-4 w-4 text-orange-700" aria-hidden={true} />
        <p className="text-sm text-orange-900">
          This is a <strong>demo event</strong> with sample data for product
          previews.
        </p>
        <button
          type="button"
          onClick={handleExplore}
          className="ml-auto rounded-md bg-orange-600 px-3 py-1 text-xs font-semibold text-white hover:bg-orange-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
        >
          Explore Demo Mode →
        </button>
      </div>
    </div>
  );
}

/**
 * Sticky high-contrast demo role bar — only after explicit demo-preview
 * opt-in (session cookie, `?demo=` role, or discovery entry). Role is read
 * from the optional server prop, then `?demo=` URL, then localStorage.
 * Does not auto-activate merely because Event.demoMode is true (#387).
 */
function readClientDemoRole(): string | null {
  if (typeof window === 'undefined') return null;
  const fromUrl = parseDemoRole(
    new URLSearchParams(window.location.search).get('demo')
  );
  if (fromUrl) return fromUrl;
  return parseDemoRole(window.localStorage.getItem(DEMO_ROLE_STORAGE_KEY));
}

export function DemoRoleSelector({
  eventSlug,
  currentRole: currentRoleProp,
}: {
  eventSlug: string;
  /** Optional server-parsed role; when omitted, client reads URL/localStorage. */
  currentRole?: string | null;
}) {
  const roles = DEMO_ROLES.map((value) => ({
    value,
    label: DEMO_ROLE_LABELS[value],
  }));
  const defaultProfiles = getDemoDefaultProfileLinks(eventSlug);
  const organizerNav = getDemoOrganizerNav(eventSlug);

  // Prop is source of truth when provided (including explicit null). When
  // omitted, read URL/localStorage during render (role changes navigate fully).
  const currentRole =
    currentRoleProp !== undefined ? currentRoleProp : readClientDemoRole();
  const currentDemoRole = parseDemoRole(currentRole);

  // Refresh the UI-only demo session while the full bar is shown (visitor
  // already opted in). Never call this from the default public layout.
  useEffect(() => {
    setDemoSessionClient(eventSlug);
  }, [eventSlug]);

  const navigateToRole = (role: DemoRole | '') => {
    if (typeof window === 'undefined') return;
    if (role) {
      window.localStorage.setItem(DEMO_ROLE_STORAGE_KEY, role);
      setDemoSessionClient(eventSlug);
      // Load that persona's default profile (full path), not just a query flag.
      window.location.href = getDemoDefaultProfileHref(role, eventSlug);
      return;
    }
    clearDemoSessionClient();
    const url = new URL(window.location.href);
    url.searchParams.delete('demo');
    window.location.href = url.toString();
  };

  return (
    <div
      className="sticky top-0 z-50 border-b border-orange-800 bg-orange-600 text-white shadow-sm"
      role="region"
      aria-label="Demo Mode"
      data-demo-role-bar="true"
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
              <strong className="capitalize text-white">
                {currentDemoRole
                  ? DEMO_ROLE_LABELS[currentDemoRole]
                  : currentRole}
              </strong>{' '}
              (read-only)
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label htmlFor="demo-role" className="text-sm text-white">
              Preview as:
            </label>
            <select
              id="demo-role"
              value={currentDemoRole || ''}
              onChange={(e) =>
                navigateToRole((e.target.value || '') as DemoRole | '')
              }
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
            {currentDemoRole ? (
              <Link
                href={getDemoDefaultProfileHref(currentDemoRole, eventSlug)}
                onClick={() => setDemoSessionClient(eventSlug)}
                className="rounded-md bg-white px-2.5 py-1 text-xs font-bold text-orange-900 transition-colors hover:bg-orange-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                data-demo-default-profile={currentDemoRole}
              >
                Load default profile
              </Link>
            ) : null}
            <button
              type="button"
              onClick={() => navigateToRole('')}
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
            Default profiles
          </span>
          {defaultProfiles.map((link) => (
            <Link
              key={link.role}
              href={link.href}
              onClick={() => setDemoSessionClient(eventSlug)}
              className={
                link.role === currentDemoRole
                  ? 'inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-0.5 text-xs font-bold text-orange-900 transition-colors hover:bg-orange-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-white'
                  : 'rounded-md border border-white/50 bg-orange-900/40 px-2 py-0.5 text-xs font-medium text-white transition-colors hover:bg-orange-900/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-white'
              }
              data-demo-default-profile={link.role}
            >
              {link.label}
            </Link>
          ))}
          {currentDemoRole === 'organizer'
            ? organizerNav.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setDemoSessionClient(eventSlug)}
                  className="rounded-md border border-white/50 bg-orange-900/40 px-2 py-0.5 text-xs font-medium text-white transition-colors hover:bg-orange-900/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  {item.label}
                </Link>
              ))
            : null}
        </div>
      </div>
    </div>
  );
}

/**
 * Compact sitewide Demo Mode indicator. Server call sites pass `active` from
 * `readDemoSessionCookies()`, which requires BOTH the UI-only demo session
 * cookie AND Event.demoMode still enabled for the session scope (#1210).
 * A stale cookie against a non-demo install must render nothing.
 *
 * Exit clears the cookies. Does not grant access; auth stays on
 * requireAdminOrDemoEvent (cookie alone never authorizes — #387).
 *
 * Suppresses itself on the previewed event's own pages so it never stacks
 * above the full DemoRoleSelector from the event-scoped layout.
 *
 * `scope`:
 * - `"all"` (default) — show on any non-event-scoped path when session active
 * - `"admin"` — intended for (admin) layout server render
 * - `"public"` — hide under `/organizer` so the admin layout owns the bar
 *   (avoids double-render when both root and admin mount this component)
 */
export function SitewideDemoIndicator({
  active: activeProp,
  eventSlug: eventSlugProp,
  scope = 'all',
}: {
  /**
   * Server-resolved demo-preview session (cookie AND demoMode). Prefer always
   * passing this from layouts that call `readDemoSessionCookies()`. When
   * omitted, falls back to document.cookie only — that path cannot see
   * Event.demoMode and should not be used for production layouts.
   */
  active?: boolean;
  /** Optional cos-demo-event-slug for back-to-event links. */
  eventSlug?: string | null;
  scope?: 'all' | 'admin' | 'public';
}) {
  const pathname = usePathname() ?? '';

  // Server prop is authoritative when provided (already pairs cookie + demoMode).
  // Client cookie fallback is for tests / non-layout mounts only.
  const active =
    activeProp !== undefined
      ? activeProp
      : isDemoSessionCookieActive(readDemoCookieClient(DEMO_SESSION_COOKIE));
  const eventSlug =
    activeProp !== undefined
      ? (eventSlugProp ?? null)
      : parseDemoEventSlugCookie(readDemoCookieClient(DEMO_EVENT_SLUG_COOKIE));

  // Split ownership between root (public/site) and admin layout.
  if (scope === 'public' && pathname.startsWith('/organizer')) {
    return null;
  }
  if (scope === 'admin' && !pathname.startsWith('/organizer')) {
    return null;
  }

  const suppressed = shouldSuppressSitewideDemoBar(pathname, eventSlug);

  if (!active || suppressed) {
    return null;
  }

  const handleExit = () => {
    clearDemoSessionClient();
    // Full navigation so server layouts re-read cookies without the signal.
    window.location.href = pathname || '/';
  };

  return (
    <div
      className="sticky top-0 z-50 border-b border-orange-800 bg-orange-600 text-white shadow-sm"
      role="region"
      aria-label="Demo Mode"
      data-demo-sitewide-bar="true"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Eye className="h-4 w-4 text-white" aria-hidden={true} />
          <span className="text-sm font-semibold text-white">Demo Mode</span>
        </div>
        <span className="text-sm text-white/90">
          Preview session active (read-only UI indicator)
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {eventSlug && (
            <>
              <Link
                href={`/organizer/events/${eventSlug}`}
                className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-0.5 text-xs font-bold text-orange-900 transition-colors hover:bg-orange-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <LayoutDashboard className="h-3.5 w-3.5" aria-hidden={true} />
                Open Admin Panel →
              </Link>
              <Link
                href={`/events/${eventSlug}`}
                className="rounded-md border border-white/50 bg-orange-900/40 px-2 py-0.5 text-xs font-medium text-white transition-colors hover:bg-orange-900/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Back to event
              </Link>
            </>
          )}
          <button
            type="button"
            onClick={handleExit}
            className="text-sm font-medium text-white underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 rounded"
            title="Exit demo mode"
          >
            Exit
          </button>
        </div>
      </div>
    </div>
  );
}
