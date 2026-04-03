'use client';

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { Settings, Calendar, Radio, LayoutDashboard } from 'lucide-react';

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
      href: `/admin/events/${slug}`,
      icon: LayoutDashboard,
      isActive: pathname === `/admin/events/${slug}`,
    },
    {
      name: 'Schedule',
      href: `/admin/events/${slug}/schedule`,
      icon: Calendar,
      isActive: isActive('/schedule'),
    },
    {
      name: 'Virtual',
      href: `/admin/events/${slug}/virtual`,
      icon: Radio,
      isActive: isActive('/virtual'),
    },
    {
      name: 'Settings',
      href: `/admin/events/${slug}/settings`,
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
