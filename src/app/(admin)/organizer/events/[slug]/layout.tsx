'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ComponentType, KeyboardEvent, ReactNode } from 'react';
import {
  Settings,
  Calendar,
  Radio,
  LayoutDashboard,
  Ticket,
  FileText,
  GraduationCap,
  QrCode,
  Globe,
  Mail,
  ClipboardList,
  Award,
  Wallet,
  MessageSquare,
  Plug,
  ChevronLeft,
  ChevronRight,
  Menu,
} from 'lucide-react';

export interface NavItem {
  name: string;
  href: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  isActive: boolean;
}

interface NavContentProps {
  items: NavItem[];
  collapsed: boolean;
  onItemClick: () => void;
  id: string;
  ariaLabel: string;
}

export function NavContent({
  items,
  collapsed,
  onItemClick,
  id,
  ariaLabel,
}: NavContentProps) {
  return (
    <nav id={id} aria-label={ariaLabel} className="flex flex-col gap-1 py-4">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <Link
            key={item.name}
            href={item.href}
            onClick={onItemClick}
            aria-current={item.isActive ? 'page' : undefined}
            className={`flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              item.isActive
                ? 'bg-blue-600/20 text-blue-400'
                : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800'
            }`}
            title={collapsed ? item.name : undefined}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden={true} />
            <span className={collapsed ? 'sr-only' : undefined}>{item.name}</span>
          </Link>
        );
      })}
    </nav>
  );
}

interface EventLayoutProps {
  children: ReactNode;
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

export default function EventLayout({ children }: EventLayoutProps) {
  const params = useParams();
  const pathname = usePathname();
  const slug = params.slug as string;
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileDrawerRef = useRef<HTMLElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);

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

  const isActive = (path: string) => pathname.includes(path);

  const navItems: NavItem[] = [
    {
      name: 'Overview',
      href: `/organizer/events/${slug}`,
      icon: LayoutDashboard,
      isActive: pathname === `/organizer/events/${slug}` || isActive('/analytics'),
    },
    {
      name: 'Traffic',
      href: `/organizer/events/${slug}/traffic`,
      icon: Globe,
      isActive: isActive('/traffic'),
    },
    {
      name: 'Schedule',
      href: `/organizer/events/${slug}/schedule`,
      icon: Calendar,
      isActive: isActive('/schedule'),
    },
    {
      name: 'Tickets',
      href: `/organizer/events/${slug}/tickets`,
      icon: Ticket,
      isActive: isActive('/tickets'),
    },
    {
      name: 'CFP',
      href: `/organizer/events/${slug}/cfp`,
      icon: FileText,
      isActive: isActive('/cfp'),
    },
    {
      name: 'Scholarships',
      href: `/organizer/events/${slug}/scholarships`,
      icon: GraduationCap,
      isActive: isActive('/scholarships'),
    },
    {
      name: 'Sponsors',
      href: `/organizer/events/${slug}/sponsorship`,
      icon: Award,
      isActive: isActive('/sponsorship'),
    },
    {
      name: 'Budget',
      href: `/organizer/events/${slug}/expenses`,
      icon: Wallet,
      isActive: isActive('/expenses'),
    },
    {
      name: 'Check-in',
      href: `/organizer/events/${slug}/checkin`,
      icon: QrCode,
      isActive: isActive('/checkin'),
    },
    {
      name: 'Messaging',
      href: `/organizer/events/${slug}/messaging`,
      icon: MessageSquare,
      isActive: isActive('/messaging'),
    },
    {
      name: 'Reports',
      href: `/organizer/events/${slug}/reports`,
      icon: ClipboardList,
      isActive: isActive('/reports'),
    },
    {
      name: 'ESP',
      href: `/organizer/events/${slug}/esp`,
      icon: Mail,
      isActive: isActive('/esp'),
    },
    {
      name: 'Virtual',
      href: `/organizer/events/${slug}/virtual`,
      icon: Radio,
      isActive: isActive('/virtual'),
    },
    {
      name: 'Integrations',
      href: `/organizer/events/${slug}/integrations`,
      icon: Plug,
      isActive: isActive('/integrations'),
    },
    {
      name: 'Settings',
      href: `/organizer/events/${slug}/settings`,
      icon: Settings,
      isActive: isActive('/settings'),
    },
  ];

  return (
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
            aria-label="Event navigation"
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
            <div className="flex-1 overflow-y-auto px-2">
              <NavContent
                id="event-mobile-navigation"
                ariaLabel="Event pages"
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
        aria-label="Event navigation"
      >
        <div className="flex items-center justify-end border-b border-gray-700 px-2 py-3">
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
            ariaLabel="Event pages"
            items={navItems}
            collapsed={collapsed}
            onItemClick={() => {}}
          />
        </div>
      </aside>

      {/* Main content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <div className="flex items-center border-b border-gray-700 px-4 py-3 md:hidden">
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
        </div>

        {/* Page content */}
        <div className="flex-1">{children}</div>
      </div>
    </div>
  );
}
