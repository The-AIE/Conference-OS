'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * StickyCountdownBar: a slim bar pinned to the bottom of the viewport,
 * site-wide, counting down to the next published event. Separate from
 * <CountdownTimer /> (the big card version embedded in the homepage's
 * "Save the Date" section) — this one is compact, fixed-position, and
 * lives in the root layout so it persists across navigation.
 *
 * Hidden on /organizer (admin console), auth pages, and /setup* — a
 * marketing countdown has no place inside the admin app or auth flow.
 *
 * The bar carries the event's call to action when there is one (tickets, or
 * the owner's pre-sale CTA). Without one it links to the event page — except
 * on that page, where a link would only reload it.
 */

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useCountdown } from '@/lib/hooks/use-countdown';

const HIDDEN_PREFIXES = ['/organizer', '/sign-in', '/sign-up', '/setup', '/unauthorized'];

type NextEventCta = { label: string; href: string; external: boolean };

type NextEvent = {
  name: string;
  slug: string;
  startDate: string;
  cta?: NextEventCta | null;
} | null;

const BAR_ROW_CLASS =
  'mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2 text-white sm:justify-between sm:px-6';

export function StickyCountdownBar() {
  const pathname = usePathname();
  const [nextEvent, setNextEvent] = useState<NextEvent>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/public/next-event')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setNextEvent(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // The page hero already shows the countdown and its call to action. Stay out
  // of the way while it is on screen, and appear once it scrolls away. Pages
  // without a hero (or browsers without IntersectionObserver) show the bar.
  // The observation is tagged with the path it was made on, so a stale
  // reading from the previous page never hides the bar after navigation.
  const [heroSeen, setHeroSeen] = useState<{
    path: string | null;
    onScreen: boolean;
  }>({ path: null, onScreen: false });
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const hero = document.querySelector('[data-page-hero]');
    if (!hero) return undefined;
    const observer = new IntersectionObserver((entries) => {
      // Records can arrive batched (entered, then left) and are queued in
      // order, so only the last one says where the hero is now.
      const latest = entries[entries.length - 1];
      if (!latest) return;
      setHeroSeen({ path: pathname, onScreen: latest.isIntersecting });
    });
    observer.observe(hero);
    return () => observer.disconnect();
  }, [pathname]);
  const heroOnScreen = heroSeen.path === pathname && heroSeen.onScreen;

  const remaining = useCountdown(nextEvent?.startDate ?? null);

  const hidden = HIDDEN_PREFIXES.some((p) => pathname?.startsWith(p));
  if (hidden || !nextEvent || !remaining || heroOnScreen) return null;

  const eventPath = `/events/${nextEvent.slug}`;
  const onEventPage = pathname === eventPath || pathname === `${eventPath}/`;
  const cta = nextEvent.cta ?? null;
  const href = cta ? cta.href : onEventPage ? null : eventPath;

  const content = (
    <>
      <span className="text-xs font-medium text-white/75 sm:text-sm">
        Counting down to <span className="text-white">{nextEvent.name}</span>
      </span>
      <span className="flex items-center gap-3">
        <span className="flex items-center gap-2 font-mono-stat text-xs font-semibold text-[#66AAFF] sm:text-sm">
          <span>{remaining.days}d</span>
          <span>{String(remaining.hours).padStart(2, '0')}h</span>
          <span>{String(remaining.minutes).padStart(2, '0')}m</span>
          <span>{String(remaining.seconds).padStart(2, '0')}s</span>
        </span>
        {cta ? (
          <span className="text-xs font-semibold text-white sm:text-sm" data-countdown-cta>
            {cta.label} <span aria-hidden="true">→</span>
          </span>
        ) : null}
      </span>
    </>
  );

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-[#0B1426]/95 backdrop-blur"
      role="complementary"
      aria-label={`Countdown to ${nextEvent.name}`}
    >
      {href ? (
        <a
          href={href}
          {...(cta?.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          className={`${BAR_ROW_CLASS} min-h-11 transition-colors hover:bg-white/5`}
        >
          {content}
        </a>
      ) : (
        <div className={BAR_ROW_CLASS}>{content}</div>
      )}
    </div>
  );
}
