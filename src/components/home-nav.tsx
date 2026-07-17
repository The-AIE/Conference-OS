/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * HomeNav: minimal public landing-page nav — Events, News, About only.
 * No login/admin surfaced here by design; /admin stays reachable by
 * direct URL for organizers, it's just not part of this public nav.
 * No client JS needed: links wrap naturally on narrow viewports instead
 * of a hamburger menu, keeping the whole homepage server-renderable.
 */

import Link from 'next/link';

const navLinks = [
  { label: 'Events', href: '/events' },
  { label: 'News', href: 'https://github.com/mrhinkle/conference-os/releases', external: true },
  { label: 'About', href: '#about' },
];

export function HomeNav() {
  return (
    <header className="absolute inset-x-0 top-0 z-20">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-6 sm:px-6">
        <Link href="/" className="text-lg font-bold tracking-tight text-white" aria-label="ConferenceOS — Home">
          Conference<span className="text-[#66AAFF]">OS</span>
        </Link>
        <nav className="flex items-center gap-6">
          {navLinks.map((link) =>
            link.external ? (
              <a
                key={link.label}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm font-medium text-white/70 transition-colors duration-150 hover:text-white"
              >
                {link.label}
              </a>
            ) : (
              <Link
                key={link.label}
                href={link.href}
                className="text-sm font-medium text-white/70 transition-colors duration-150 hover:text-white"
              >
                {link.label}
              </Link>
            )
          )}
        </nav>
      </div>
    </header>
  );
}
