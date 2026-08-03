/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';

interface ConfirmPageProps {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ id?: string; emailSent?: string }>;
}

export default async function MediaConfirmPage({
  params,
  searchParams,
}: ConfirmPageProps) {
  const { eventSlug } = await params;
  const { id, emailSent } = await searchParams;
  // Non-PII boolean only (no address, no application content) — set by
  // media-apply-form.tsx when sendEmail() reported failure, so this page
  // never claims a confirmation email went out when it didn't (#791 round 2
  // HIGH finding).
  const emailConfirmed = emailSent !== '0';

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true },
  });

  if (!event) {
    notFound();
  }

  // Optional id check — never expose email or other PII on this public page.
  let verified = false;
  if (id && typeof id === 'string' && id.length > 0 && id.length <= 64) {
    const row = await prisma.mediaRegistration.findFirst({
      where: { id, eventId: event.id },
      select: { id: true },
    });
    verified = Boolean(row);
  }

  return (
    <main className="flex min-h-[70vh] items-center bg-gradient-to-b from-slate-50 to-white px-4 py-16 dark:from-slate-950 dark:to-slate-900 sm:px-6">
      <section
        aria-labelledby="media-confirm-heading"
        className="mx-auto w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-slate-700 dark:bg-slate-800 sm:p-12"
        data-testid="media-apply-confirm"
      >
        <p className="text-sm font-semibold uppercase tracking-wider text-nebula-700 dark:text-nebula-400">
          {event.name}
        </p>
        <h1
          id="media-confirm-heading"
          className="mt-2 text-3xl font-bold text-slate-900 dark:text-white"
        >
          Application received
        </h1>
        <p className="mx-auto mt-4 max-w-lg text-base leading-7 text-slate-600 dark:text-slate-300">
          {verified
            ? emailConfirmed
              ? 'Thanks for applying for media credentials. We emailed a confirmation and will follow up when your request is reviewed.'
              : 'Thanks for applying for media credentials. Your application was received, but we could not confirm the confirmation email sent — we will still follow up when your request is reviewed.'
            : 'If you submitted a media credentials request, we received it. Check your email for confirmation and next steps.'}
        </p>
        <div className="mt-8">
          <Link
            href={`/events/${eventSlug}`}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-nebula-500 px-5 py-2.5 font-semibold text-white transition-colors hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-800"
          >
            Back to event
          </Link>
        </div>
      </section>
    </main>
  );
}
