'use client';

import { ReactNode, useState } from 'react';
import Link from 'next/link';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { Menu, X, Rocket } from 'lucide-react';
import { useParams } from 'next/navigation';

interface PublicLayoutProps {
  children: ReactNode;
}

const navItems = (eventSlug: string) => [
  { href: `/${eventSlug}`, label: 'Home' },
  { href: `/${eventSlug}/schedule`, label: 'Schedule' },
  { href: `/${eventSlug}/cfp`, label: 'CFP' },
  { href: `/${eventSlug}/scholarships`, label: 'Scholarships' },
  { href: `/${eventSlug}/register`, label: 'Tickets' },
];

export default function PublicLayout({ children }: PublicLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const params = useParams();
  const eventSlug = (params?.eventSlug as string) || '';

  const items = navItems(eventSlug);

  return (
    <div className="flex min-h-screen flex-col bg-white">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-space-900/95 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            {/* Logo/Title */}
            <Link href={`/${eventSlug}`} className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-nebula-500 to-rocket-400">
                <Rocket className="h-4 w-4 text-white" />
              </div>
              <span className="hidden sm:inline text-lg font-bold tracking-tight text-white">
                Conference
              </span>
            </Link>

            {/* Desktop Navigation */}
            <nav className="hidden md:flex items-center gap-1">
              {items.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="rounded-md px-3 py-2 text-sm font-medium text-gray-300 transition-colors hover:bg-white/10 hover:text-white"
                >
                  {item.label}
                </Link>
              ))}
              <Link
                href={`/${eventSlug}/register`}
                className="ml-2 rounded-full bg-nebula-500 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-nebula-600"
              >
                Register
              </Link>
            </nav>

            {/* Right side actions */}
            <div className="flex items-center gap-4">
              <ConditionalUserButton />
              <button
                onClick={() => setSidebarOpen(!sidebarOpen)}
                className="md:hidden rounded-md text-gray-300 hover:text-white"
                aria-label="Toggle navigation menu"
              >
                {sidebarOpen ? (
                  <X className="h-6 w-6" />
                ) : (
                  <Menu className="h-6 w-6" />
                )}
              </button>
            </div>
          </div>

          {/* Mobile Navigation */}
          {sidebarOpen && (
            <nav className="border-t border-white/10 px-2 py-4 md:hidden space-y-1">
              {items.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="block rounded-md px-3 py-2 text-sm font-medium text-gray-300 transition-colors hover:bg-white/10 hover:text-white"
                  onClick={() => setSidebarOpen(false)}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          )}
        </div>
      </header>

      {/* Main content */}
      <main className="flex-1">{children}</main>

      {/* Footer */}
      <footer className="border-t border-white/10 bg-space-900">
        <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          <div className="text-center text-sm text-gray-400">
            <p>&copy; 2026 ConferenceOS. All rights reserved.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
