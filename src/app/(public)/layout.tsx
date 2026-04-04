'use client';

import { ReactNode, useState, useEffect } from 'react';
import Link from 'next/link';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { Menu, X, MessageCircle } from 'lucide-react';
import { useParams } from 'next/navigation';

interface PublicLayoutProps {
  children: ReactNode;
}

const navItems = (eventSlug: string) => [
  { href: `/${eventSlug}`, label: 'Home' },
  { href: `/${eventSlug}/schedule`, label: 'Schedule' },
  { href: `/${eventSlug}/cfp`, label: 'CFP' },
  { href: `/${eventSlug}/scholarships`, label: 'Scholarships' },
  { href: `/${eventSlug}/tickets`, label: 'Tickets' },
];

export default function PublicLayout({ children }: PublicLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const params = useParams();
  const eventSlug = params?.eventSlug as string || '';

  const items = navItems(eventSlug);

  return (
    <div className="flex min-h-screen flex-col bg-white">
      {/* Header */}
      <header className="border-b border-gray-200 bg-white sticky top-0 z-40">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            {/* Logo/Title */}
            <Link href={`/${eventSlug}`} className="flex items-center gap-2">
              <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-blue-600 to-purple-600" />
              <span className="hidden sm:inline text-lg font-semibold text-gray-900">
                Conference
              </span>
            </Link>

            {/* Desktop Navigation */}
            <nav className="hidden md:flex items-center gap-1">
              {items.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="px-3 py-2 text-sm font-medium text-gray-700 hover:text-gray-900 hover:bg-gray-50 rounded-md transition-colors"
                >
                  {item.label}
                </Link>
              ))}
            </nav>

            {/* Right side actions */}
            <div className="flex items-center gap-4">
              <ConditionalUserButton />
              <button
                onClick={() => setSidebarOpen(!sidebarOpen)}
                className="md:hidden rounded-md text-gray-600 hover:text-gray-900"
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
            <nav className="border-t border-gray-200 px-2 py-4 md:hidden space-y-1">
              {items.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="block px-3 py-2 text-sm font-medium text-gray-700 hover:text-gray-900 hover:bg-gray-50 rounded-md transition-colors"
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
      <main className="flex-1">
        {children}
      </main>

      {/* Support Chat Widget Placeholder */}
      <div className="fixed bottom-4 right-4 z-50">
        <button
          className="flex h-12 w-12 items-center justify-center rounded-full bg-blue-600 text-white shadow-lg hover:bg-blue-700 transition-colors"
          title="Support Chat"
        >
          <MessageCircle className="h-6 w-6" />
        </button>
      </div>

      {/* Footer */}
      <footer className="border-t border-gray-200 bg-gray-50">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
          <div className="text-center text-sm text-gray-600">
            <p>&copy; 2026 Conference OS. All rights reserved.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
