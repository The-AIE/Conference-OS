'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { Settings, Calendar, Radio, LayoutDashboard, Ticket, FileText, GraduationCap, QrCode, Globe, Mail, ClipboardList, Award, MessageSquare } from 'lucide-react';

interface EventLayoutProps {
  children: React.ReactNode;
}

export default function EventLayout({ children }: EventLayoutProps) {
  const params = useParams();
  const pathname = usePathname();
  const slug = params.slug as string;

  const isActive = (path: string) => pathname.includes(path);

  const tabs = [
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
    <div>
      {/* Sub-navigation Tabs */}
      <div className="border-b border-gray-700 mb-8">
        <div className="flex gap-8 overflow-x-auto">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <Link
                key={tab.name}
                href={tab.href}
                className={`flex items-center gap-2 px-1 py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                  tab.isActive
                    ? 'border-blue-500 text-blue-400'
                    : 'border-transparent text-gray-400 hover:text-gray-300'
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.name}
              </Link>
            );
          })}
        </div>
      </div>

      {/* Page Content */}
      {children}
    </div>
  );
}
