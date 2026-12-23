'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ComponentType, ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Award,
  ChevronLeft,
  ClipboardCheck,
  Eye,
  FlaskConical,
  KeyRound,
  Mail,
  Megaphone,
  Plug,
  RefreshCw,
  Server,
  ShieldCheck,
  Signpost,
  Sparkles,
  Users,
} from 'lucide-react';

export const SITE_ADMIN_INDEX_HREF = '/organizer/admin';

export type SiteAdminToolNavItem = {
  href: string;
  title: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
};

/** Keep titles for tools under `/organizer/admin/*` aligned with the administration index cards. */
export const SITE_ADMIN_TOOL_NAV: readonly SiteAdminToolNavItem[] = [
  { href: '/organizer/admin/karma', title: 'Karma activities', icon: Sparkles },
  { href: '/organizer/admin/badges', title: 'Achievement badges', icon: Award },
  { href: '/organizer/admin/users', title: 'Users & roles', icon: Users },
  { href: '/organizer/admin/mcp-access', title: 'MCP admin access', icon: KeyRound },
  { href: '/organizer/admin/hardening', title: 'Site hardening', icon: ShieldCheck },
  { href: '/organizer/admin/integrations', title: 'Integrations', icon: Plug },
  { href: '/organizer/admin/esp', title: 'ESP', icon: Mail },
  { href: '/organizer/admin/navigation', title: 'Navigation', icon: Signpost },
  { href: '/organizer/admin/announcement', title: 'Site announcement', icon: Megaphone },
  { href: '/organizer/admin/demo-mode', title: 'Demo Mode', icon: Eye },
  { href: '/organizer/admin/qa-mode', title: 'QA walkthrough', icon: ClipboardCheck },
  { href: '/organizer/admin/test-mode', title: 'Test Mode', icon: FlaskConical },
  { href: '/organizer/admin/system', title: 'System', icon: Server },
  { href: '/organizer/admin/updates', title: 'Updates', icon: RefreshCw },
];

const ACTIVE_LINK_CLASS = 'bg-blue-600/20 text-blue-400';
const INACTIVE_LINK_CLASS = 'text-gray-400 hover:bg-gray-800 hover:text-gray-200';
const LINK_BASE_CLASS =
  'flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';

function normalizePath(value: string): string {
  const path = value.split(/[?#]/, 1)[0] || '/';
  if (path === '/') return path;
  return path.replace(/\/+$/, '');
}

/** Exact pathname match (trailing slash ignored). Index does not prefix-match tools. */
export function isSiteAdminNavItemActive(pathname: string, href: string): boolean {
  return normalizePath(pathname) === normalizePath(href);
}

function NavItemLink({
  href,
  title,
  icon: Icon,
  isActive,
  shrink = false,
}: {
  href: string;
  title: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  isActive: boolean;
  shrink?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={isActive ? 'page' : undefined}
      className={`${LINK_BASE_CLASS} ${shrink ? 'shrink-0 whitespace-nowrap' : ''} ${isActive ? ACTIVE_LINK_CLASS : INACTIVE_LINK_CLASS}`}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden={true} />
      <span>{title}</span>
    </Link>
  );
}

function ToolNav({
  id,
  pathname,
  orientation = 'vertical',
}: {
  id: string;
  pathname: string;
  orientation?: 'vertical' | 'horizontal';
}) {
  return (
    <nav
      id={id}
      aria-label="Site administration tools"
      className={
        orientation === 'horizontal'
          ? 'flex flex-row flex-nowrap gap-1 py-2'
          : 'flex flex-col gap-1 py-4'
      }
    >
      {SITE_ADMIN_TOOL_NAV.map((item) => (
        <NavItemLink
          key={item.href}
          href={item.href}
          title={item.title}
          icon={item.icon}
          isActive={isSiteAdminNavItemActive(pathname, item.href)}
          shrink={orientation === 'horizontal'}
        />
      ))}
    </nav>
  );
}

export default function SiteAdminShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '';
  const indexActive = isSiteAdminNavItemActive(pathname, SITE_ADMIN_INDEX_HREF);

  return (
    <div className="flex min-h-full">
      <aside
        className="hidden w-52 shrink-0 flex-col border-r border-gray-700 bg-gray-900 md:flex"
        aria-label="Site administration"
      >
        <div className="border-b border-gray-700 px-3 py-3">
          <Link
            href={SITE_ADMIN_INDEX_HREF}
            aria-current={indexActive ? 'page' : undefined}
            className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden={true} />
            Site administration
          </Link>
          <p className="mt-1 text-sm font-semibold text-white">Administration</p>
          <p className="mt-0.5 text-xs text-gray-500">Site tools</p>
        </div>
        <div className="flex-1 overflow-y-auto px-2">
          <ToolNav id="site-admin-desktop-navigation" pathname={pathname} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-gray-700 px-3 py-2 md:hidden">
          <Link
            href={SITE_ADMIN_INDEX_HREF}
            aria-current={indexActive ? 'page' : undefined}
            className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden={true} />
            Site administration
          </Link>
          <div className="overflow-x-auto">
            <ToolNav
              id="site-admin-mobile-navigation"
              pathname={pathname}
              orientation="horizontal"
            />
          </div>
        </div>

        <div className="flex-1 px-4 py-6 sm:px-6 sm:py-8">{children}</div>
      </div>
    </div>
  );
}
