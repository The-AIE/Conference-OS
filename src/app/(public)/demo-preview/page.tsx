/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { eventAccessCookieName } from '@/lib/event-access';
import { resolvePublicEventAccess } from '@/lib/public-event-access';
import { prisma } from '@/lib/db';
import { isPubliclyListedVisibility } from '@/lib/event-access';
import { buildSignInUrl } from '@/lib/auth-redirect';
import {
  DEMO_PREVIEW_INTERSTITIAL_PATH,
  isSafeDemoPreviewNextPath,
  parseDemoEventSlugCookie,
} from '@/lib/demo-mode';
import DemoPreviewInterstitialClient from './demo-preview-client';

export const metadata = {
  title: 'Demo preview',
  robots: { index: false, follow: false },
};

/**
 * Shared organizer links for demo events land on this public interstitial. Setting cos-demo-session
 * requires an explicit click; merely visiting never opts the visitor in.
 */
export default async function DemoPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string; next?: string }>;
}) {
  const sp = await searchParams;
  const slug = parseDemoEventSlugCookie(sp.event ?? null);
  if (!slug) {
    redirect('/');
  }

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      demoMode: true,
      visibility: true,
    },
  });

  if (!event) {
    redirect('/');
  }

  const nextRaw = typeof sp.next === 'string' ? sp.next : '';
  const nextPath = isSafeDemoPreviewNextPath(nextRaw, slug)
    ? nextRaw
    : `/organizer/events/${slug}`;

  // Non-demo events keep the Clerk gate — send cold visitors to sign-in.
  if (event.demoMode !== true || !isPubliclyListedVisibility(event.visibility)) {
    redirect(buildSignInUrl(nextPath));
  }

  const access = await resolvePublicEventAccess(slug, (await cookies()).get(eventAccessCookieName(slug))?.value);
  if (!access.ok) {
    if (access.status === 401) redirect(`/events/${slug}/access`);
    notFound();
  }

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-lg flex-col justify-center px-4 py-12">
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-400">
        Demo preview
      </p>
      <h1 className="mt-2 text-3xl font-bold text-white">{event.name}</h1>
      <p className="mt-3 text-sm leading-6 text-gray-300">
        You&rsquo;re about to open the organizer workspace for this{' '}
        <strong className="text-white">sample event</strong>. Everything you see
        is read-only demo data — not a live production conference. No account is
        required.
      </p>
      <p className="mt-2 text-sm text-gray-400">
        Continuing sets a browser cookie so ConferenceOS can show the demo UI.
        It does not create a login and never allows edits.
      </p>

      <DemoPreviewInterstitialClient
        eventSlug={event.slug}
        eventName={event.name}
        nextPath={nextPath}
      />

      <p className="mt-8 text-center text-xs text-gray-500">
        Prefer a signed-in view?{' '}
        <Link
          href={buildSignInUrl(nextPath)}
          className="text-blue-400 hover:text-blue-300"
        >
          Sign in
        </Link>
        {' · '}
        <Link href="/" className="text-gray-400 hover:text-gray-200">
          Home
        </Link>
        {' · '}
        <Link
          href={DEMO_PREVIEW_INTERSTITIAL_PATH}
          className="sr-only"
          tabIndex={-1}
        >
          demo-preview
        </Link>
      </p>
    </div>
  );
}
