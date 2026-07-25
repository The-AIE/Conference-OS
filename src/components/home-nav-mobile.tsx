'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import Link from 'next/link';
import { Menu, X } from 'lucide-react';
import { HomeNavAuth } from './home-nav-auth';
import { SearchForm } from './search-form';

interface HomeNavLink {
  label: string;
  href: string;
  external?: boolean;
}

interface HomeNavMobileProps {
  links: HomeNavLink[];
}

export function HomeNavMobile({ links }: HomeNavMobileProps) {
  const [open, setOpen] = useState(false);

  const close = () => setOpen(false);

  return (
    <div className="md:hidden">
      <button
        type="button"
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-white/20 text-white transition-colors hover:bg-white/10"
        aria-label={open ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={open}
        aria-controls="home-mobile-navigation"
        onClick={() => setOpen((current) => !current)}
      >
        {open ? (
          <X className="h-5 w-5" aria-hidden="true" />
        ) : (
          <Menu className="h-5 w-5" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div
          id="home-mobile-navigation"
          className="absolute inset-x-4 top-full rounded-2xl border border-white/15 bg-space-900/98 p-3 shadow-2xl backdrop-blur"
        >
          <div className="mb-3 px-1">
            <SearchForm
              action="/search"
              placeholder="Search"
              variant="public-dark"
            />
          </div>
          <nav aria-label="Primary mobile" className="space-y-1">
            {links.map((link) =>
              link.external ? (
                <a
                  key={link.label}
                  href={link.href}
                  target={link.href.startsWith('mailto:') ? undefined : '_blank'}
                  rel={link.href.startsWith('mailto:') ? undefined : 'noopener noreferrer'}
                  className="flex min-h-11 items-center rounded-lg px-3 text-sm font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                  onClick={close}
                >
                  {link.label}
                </a>
              ) : (
                <Link
                  key={link.label}
                  href={link.href}
                  className="flex min-h-11 items-center rounded-lg px-3 text-sm font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                  onClick={close}
                >
                  {link.label}
                </Link>
              )
            )}
          </nav>
          <div className="mt-3 flex flex-col gap-2 border-t border-white/10 pt-3">
            <HomeNavAuth variant="mobile" />
            <a
              href="#subscribe"
              className="flex min-h-11 items-center justify-center rounded-full bg-[#0055FF] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0044CC]"
              onClick={close}
            >
              Get the Edge
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
