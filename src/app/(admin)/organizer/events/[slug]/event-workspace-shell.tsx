'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ComponentType, KeyboardEvent, ReactNode } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Menu } from 'lucide-react';
// Tabs are auto-discovered from src/app/(admin)/organizer/_nav/*.nav.ts (issue
// #254). Adding an organizer tab is a one-file drop there — never an edit here.
import { ORGANIZER_NAV_REGISTRATIONS } from '@/app/(admin)/organizer/_nav/generated';
import {
  ORGANIZER_NAV_GROUPS,
  type OrganizerNavGroupId,
} from '@/app/(admin)/organizer/_nav/types';
import {
  filterOrganizerNavForWorkspaceAccess,
  type EventMemberNavRole,
  type EventWorkspaceNavMode,
} from '@/lib/event-member-nav';
import { filterOrganizerNavForEventType } from '@/lib/event-type';
import {
  DemoReadOnlyBanner,
  DemoReadOnlyContent,
  DemoReadOnlyProvider,
} from '@/components/demo-read-only';

export interface NavItem {
  name: string;
  href: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  isActive: boolean;
  /** Undefined pins the item above every group (Overview). */
  group?: OrganizerNavGroupId;
}

interface NavContentProps {
  items: NavItem[];
  collapsed: boolean;
  onItemClick: () => void;
  id: string;
  ariaLabel: string;
}

function NavLink({
  item,
  collapsed,
  onItemClick,
}: {
  item: NavItem;
  collapsed: boolean;
  onItemClick: () => void;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      onClick={onItemClick}
      aria-current={item.isActive ? 'page' : undefined}
      className={`flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
        item.isActive
          ? 'bg-blue-600/20 text-blue-400'
          : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'
      }`}
      title={collapsed ? item.name : undefined}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden={true} />
      <span className={collapsed ? 'sr-only' : undefined}>{item.name}</span>
    </Link>
  );
}

const GROUP_STATE_KEY = 'cos.organizer.navGroups';

/**
 * Whatever the visitor last left open. A nav that re-collapses on every click
 * is worse than the flat list it replaced (#655).
 */
function storedOpenGroups(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const stored = window.localStorage.getItem(GROUP_STATE_KEY);
    return stored ? (JSON.parse(stored) as Record<string, boolean>) : {};
  } catch {
    // Private mode or a corrupt value — defaults are fine.
    return {};
  }
}

export function NavContent({
  items,
  collapsed,
  onItemClick,
  id,
  ariaLabel,
}: NavContentProps) {
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(
    storedOpenGroups
  );

  const activeGroup = items.find((i) => i.isActive && i.group)?.group;

  const toggle = (groupId: string) => {
    setOpenGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      try {
        window.localStorage.setItem(GROUP_STATE_KEY, JSON.stringify(next));
      } catch {
        // Persistence is a nicety; never let it break navigation.
      }
      return next;
    });
  };

  const pinned = items.filter((i) => !i.group);
  const grouped = ORGANIZER_NAV_GROUPS.map((g) => ({
    ...g,
    items: items.filter((i) => i.group === g.id),
  })).filter((g) => g.items.length > 0);

  // The icon rail has no room for section headers, and hiding tabs behind a
  // label nobody can read would strand them. Render flat when collapsed.
  if (collapsed) {
    return (
      <nav id={id} aria-label={ariaLabel} className="flex flex-col gap-1 py-4">
        {items.map((item) => (
          <NavLink
            key={item.name}
            item={item}
            collapsed
            onItemClick={onItemClick}
          />
        ))}
      </nav>
    );
  }

  return (
    <nav id={id} aria-label={ariaLabel} className="flex flex-col gap-1 py-4">
      {pinned.map((item) => (
        <NavLink
          key={item.name}
          item={item}
          collapsed={false}
          onItemClick={onItemClick}
        />
      ))}

      {grouped.map((group) => {
        // Derived, not synced in an effect: the group holding the current page
        // defaults to open, and an explicit toggle overrides that default.
        const open = openGroups[group.id] ?? group.id === activeGroup;
        const panelId = `${id}-group-${group.id}`;
        return (
          <div key={group.id} className="mt-1">
            <button
              type="button"
              onClick={() => toggle(group.id)}
              aria-expanded={open}
              aria-controls={panelId}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-500 transition-colors hover:bg-gray-800 hover:text-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <span>{group.label}</span>
              <ChevronDown
                aria-hidden={true}
                className={`h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
              />
            </button>
            <div id={panelId} hidden={!open} className="flex flex-col gap-1">
              {group.items.map((item) => (
                <NavLink
                  key={item.name}
                  item={item}
                  collapsed={false}
                  onItemClick={onItemClick}
                />
              ))}
            </div>
          </div>
        );
      })}
    </nav>
  );
}

interface EventWorkspaceShellProps {
  children: ReactNode;
  eventName: string;
  eventSlug: string;
  /** EventType drives which tabs show and schedule/tickets labels (#117). */
  eventType?: string;
  /** When true, visitor is in demoMode read-only (not an admin). */
  readOnly?: boolean;
  /**
   * Workspace access mode from requireEventWorkspaceAccess.
   * mode:'member' keeps only nav segments with event-scoped page guards.
   */
  workspaceMode?: EventWorkspaceNavMode;
  /** EventMember role when workspaceMode is 'member' (nav reachability). */
  eventMemberRole?: EventMemberNavRole | null;
  /**
   * Pure EventMember REVIEWER (#446): client fallback redirect off non-CFP
   * organizer paths. Server already redirects when pathname is known.
   * Nav visibility uses workspaceMode + filterOrganizerNavForWorkspaceAccess
   * (not "CFP only") so tabs cannot dead-end at /unauthorized.
   */
  reviewerOnly?: boolean;
}

export function getFocusWrapTarget(
  currentIndex: number,
  focusableCount: number,
  shiftKey: boolean
): number | null {
  if (focusableCount <= 0) return null;
  if (shiftKey && currentIndex <= 0) return focusableCount - 1;
  if (!shiftKey && (currentIndex === -1 || currentIndex >= focusableCount - 1)) return 0;
  return null;
}

export default function EventWorkspaceShell({
  children,
  eventName,
  eventSlug,
  eventType = 'CONFERENCE',
  readOnly = false,
  workspaceMode = 'admin',
  eventMemberRole = null,
  reviewerOnly = false,
}: EventWorkspaceShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileDrawerRef = useRef<HTMLElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);

  // #446: pure REVIEWER cannot linger on non-CFP organizer surfaces even if
  // the server layout lacked a reliable pathname header this request.
  useEffect(() => {
    if (!reviewerOnly) return;
    const onCfp = /\/organizer\/events\/[^/]+\/cfp(?:\/|$)/.test(pathname);
    if (!onCfp) {
      router.replace('/reviewer');
    }
  }, [reviewerOnly, pathname, router]);

  useEffect(() => {
    if (!mobileOpen) return;

    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const fallbackTrigger = mobileTriggerRef.current;
    const focusFrame = requestAnimationFrame(() => mobileCloseRef.current?.focus());

    return () => {
      cancelAnimationFrame(focusFrame);
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      } else {
        fallbackTrigger?.focus();
      }
    };
  }, [mobileOpen]);

  const handleMobileDrawerKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setMobileOpen(false);
      return;
    }

    if (event.key !== 'Tab') return;

    const focusableElements = Array.from(
      mobileDrawerRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ) ?? []
    );
    const currentIndex = focusableElements.indexOf(document.activeElement as HTMLElement);
    const targetIndex = getFocusWrapTarget(currentIndex, focusableElements.length, event.shiftKey);

    if (targetIndex !== null) {
      event.preventDefault();
      focusableElements[targetIndex]?.focus();
    }
  };

  const eventBase = `/organizer/events/${eventSlug}`;

  // Build the sidebar from the auto-discovered registry, sorted by each tab's
  // `order`. Active-state semantics are unchanged from the former inline list:
  // a tab lights up when the path includes `/<segment>` (or, for the root
  // Overview tab, on an exact base match) plus any declared matchSegments.
  // #117: filter/relabel tabs by eventType (e.g. Dinner hides CFP/Sponsors;
  // Cohort renames Schedule → Meetings).
  // #446/#233: mode:'member' only keeps segments whose page gates admit
  // EventMembers. Prevents role-specific navigation from advertising a
  // route that will dead-end at /unauthorized.
  const navItems: NavItem[] = filterOrganizerNavForWorkspaceAccess(
    filterOrganizerNavForEventType(
      [...ORGANIZER_NAV_REGISTRATIONS].sort((a, b) => a.order - b.order),
      eventType
    ),
    {
      mode: workspaceMode,
      eventMemberRole,
    }
  ).map((reg) => {
    const selfActive = reg.isRoot
      ? pathname === eventBase
      : pathname.includes(`/${reg.segment}`);
    const extraActive =
      reg.matchSegments?.some((seg) => pathname.includes(seg)) ?? false;
    return {
      name: reg.name,
      href: reg.isRoot ? eventBase : `${eventBase}/${reg.segment}`,
      icon: reg.icon,
      isActive: selfActive || extraActive,
      group: reg.group,
    };
  });

  const canNavigateToAllEvents = workspaceMode === 'admin' && !readOnly;
  const memberScopeLabel =
    eventMemberRole === 'OWNER'
      ? 'Event owner'
      : eventMemberRole === 'ADMIN'
        ? 'Event admin'
        : eventMemberRole === 'REVIEWER'
          ? 'Event reviewer'
          : 'Event member';
  const scopeLabel = workspaceMode === 'member' ? memberScopeLabel : 'Demo — read only';
  const collapsedScopeLabel =
    workspaceMode === 'member'
      ? eventMemberRole === 'OWNER'
        ? 'Owner'
        : eventMemberRole === 'ADMIN'
          ? 'Admin'
          : eventMemberRole === 'REVIEWER'
            ? 'Reviewer'
            : 'Member'
      : 'Demo';

  const scopeHeader = (opts: { collapsed: boolean; onNavigate?: () => void }) => (
    <div
      className={`border-b border-gray-700 px-3 py-3 ${
        opts.collapsed ? 'px-2' : ''
      }`}
    >
      {!opts.collapsed ? (
        <>
          {canNavigateToAllEvents ? (
            <Link
              href="/organizer/events"
              onClick={opts.onNavigate}
              className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden={true} />
              All events
            </Link>
          ) : (
            <p
              className={`text-xs font-medium ${
                workspaceMode === 'member' ? 'text-blue-400/90' : 'text-yellow-400/90'
              }`}
            >
              {scopeLabel}
            </p>
          )}
          <p className="mt-1 truncate text-sm font-semibold text-white" title={eventName}>
            {eventName}
          </p>
          <p className="mt-0.5 text-xs text-gray-500">Event workspace</p>
        </>
      ) : canNavigateToAllEvents ? (
        <Link
          href="/organizer/events"
          onClick={opts.onNavigate}
          className="flex min-h-11 min-w-11 items-center justify-center rounded text-blue-400 hover:text-blue-300"
          title="All events"
          aria-label="Back to all events"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden={true} />
        </Link>
      ) : (
        <p
          className={`px-1 text-center text-[10px] font-medium ${
            workspaceMode === 'member' ? 'text-blue-400/90' : 'text-yellow-400/90'
          }`}
          title={scopeLabel}
        >
          {collapsedScopeLabel}
        </p>
      )}
    </div>
  );

  return (
    <DemoReadOnlyProvider readOnly={readOnly}>
    <div className="flex min-h-full">
      {/* Mobile overlay */}
      {mobileOpen && (
        <>
          <div
            className="fixed inset-0 z-20 bg-black/60 md:hidden"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          {/* Mobile slide-in drawer */}
          <aside
            ref={mobileDrawerRef}
            id="event-mobile-navigation-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`${eventName} event navigation`}
            className="fixed inset-y-0 left-0 z-30 flex w-56 flex-col border-r border-gray-700 bg-gray-900 md:hidden"
            onKeyDown={handleMobileDrawerKeyDown}
          >
            <div className="flex items-center justify-end border-b border-gray-700 px-3 py-3">
              <button
                ref={mobileCloseRef}
                type="button"
                onClick={() => setMobileOpen(false)}
                className="flex min-h-11 min-w-11 items-center justify-center rounded text-gray-400 hover:text-gray-200"
                aria-label="Close navigation"
              >
                <ChevronLeft className="h-5 w-5" aria-hidden={true} />
              </button>
            </div>
            {scopeHeader({ collapsed: false, onNavigate: () => setMobileOpen(false) })}
            <div className="flex-1 overflow-y-auto px-2">
              <NavContent
                id="event-mobile-navigation"
                ariaLabel={`${eventName} event pages`}
                items={navItems}
                collapsed={false}
                onItemClick={() => setMobileOpen(false)}
              />
            </div>
          </aside>
        </>
      )}

      {/* Desktop side nav */}
      <aside
        className={`hidden shrink-0 flex-col border-r border-gray-700 bg-gray-900 transition-all duration-200 md:flex ${
          collapsed ? 'w-14' : 'w-52'
        }`}
        aria-label={`${eventName} event navigation`}
      >
        {scopeHeader({ collapsed })}
        <div className="flex items-center justify-end border-b border-gray-700 px-2 py-2">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="flex min-h-11 min-w-11 items-center justify-center rounded text-gray-400 hover:text-gray-200"
            aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
            aria-expanded={!collapsed}
            aria-controls="event-desktop-navigation"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" aria-hidden={true} />
            ) : (
              <ChevronLeft className="h-4 w-4" aria-hidden={true} />
            )}
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-2">
          <NavContent
            id="event-desktop-navigation"
            ariaLabel={`${eventName} event pages`}
            items={navItems}
            collapsed={collapsed}
            onItemClick={() => {}}
          />
        </div>
      </aside>

      {/* Main content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <div className="flex items-center gap-3 border-b border-gray-700 px-4 py-3 md:hidden">
          <button
            ref={mobileTriggerRef}
            type="button"
            onClick={() => setMobileOpen(true)}
            className="flex min-h-11 min-w-11 items-center justify-center rounded text-gray-400 hover:text-gray-200"
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
            aria-controls="event-mobile-navigation-dialog"
          >
            <Menu className="h-5 w-5" aria-hidden={true} />
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">{eventName}</p>
            <p className="text-xs text-gray-500">Event workspace</p>
          </div>
        </div>

        {/* Page content */}
        <div className="flex-1 px-4 py-6 sm:px-6 sm:py-8">
          <DemoReadOnlyBanner />
          <DemoReadOnlyContent>{children}</DemoReadOnlyContent>
        </div>
      </div>
    </div>
    </DemoReadOnlyProvider>
  );
}
