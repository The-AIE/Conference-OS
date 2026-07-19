'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { useState } from 'react';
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
  MessageSquare,
  ChevronLeft,
  ChevronRight,
  Menu,
} from 'lucide-react';

interface NavItem {
  name: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  isActive: boolean;
}

interface NavContentProps {
  items: NavItem[];
  collapsed: boolean;
  onItemClick: () => void;
}

function NavContent({ items, collapsed, onItemClick }: NavContentProps) {
  return (
    <nav className="flex flex-col gap-1 py-4">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <Link
            key={item.name}
            href={item.href}
            onClick={onItemClick}
            className={`flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
              item.isActive
                ? 'bg-blue-600/20 text-blue-400'
                : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800'
            }`}
            title={collapsed ? item.name : undefined}
          >
            <Icon className="h-4 w-4 shrink-0" />
            {!collapsed && <span>{item.name}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

interface EventLayoutProps {
  children: React.ReactNode;
}

export default function EventLayout({ children }: EventLayoutProps) {
  const params = useParams();
  const pathname = usePathname();
  const slug = params.slug as string;
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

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
      name: 'Settings',
      href: `/organizer/events/${slug}/settings`,
      icon: Settings,
      isActive: isActive('/settings'),
    },
  ];

  return (
    <div className="flex min-h-screen">
      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-20 bg-black/60 md:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Mobile slide-in drawer */}
      <aside
        className={`fixed inset-y-0 left-0 z-30 flex flex-col w-56 bg-gray-900 border-r border-gray-700 transform transition-transform duration-200 md:hidden ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        aria-label="Event navigation"
      >
        <div className="flex items-center justify-end px-3 py-3 border-b border-gray-700">
          <button
            onClick={() => setMobileOpen(false)}
            className="p-1 text-gray-400 hover:text-gray-200 rounded"
            aria-label="Close navigation"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        </div>
        <div className="overflow-y-auto flex-1 px-2">
          <NavContent items={navItems} collapsed={false} onItemClick={() => setMobileOpen(false)} />
        </div>
      </aside>

      {/* Desktop side nav */}
      <aside
        className={`hidden md:flex flex-col shrink-0 bg-gray-900 border-r border-gray-700 transition-all duration-200 ${
          collapsed ? 'w-14' : 'w-52'
        }`}
        aria-label="Event navigation"
      >
        <div className="flex items-center justify-end px-2 py-3 border-b border-gray-700">
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="p-1 text-gray-400 hover:text-gray-200 rounded"
            aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        </div>
        <div className="overflow-y-auto flex-1 px-2">
          <NavContent items={navItems} collapsed={collapsed} onItemClick={() => {}} />
        </div>
      </aside>

      {/* Main content */}
      <div className="flex flex-col flex-1 min-w-0">
        {/* Mobile top bar */}
        <div className="flex items-center px-4 py-3 border-b border-gray-700 md:hidden">
          <button
            onClick={() => setMobileOpen(true)}
            className="p-1 text-gray-400 hover:text-gray-200 rounded"
            aria-label="Open navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>

        {/* Page content */}
        <main className="flex-1 p-6">{children}</main>
      </div>
    </div>
  );
}
