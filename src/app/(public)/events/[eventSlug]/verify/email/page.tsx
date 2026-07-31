/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import VerifyEmailClient from './verify-email-client';

interface PageProps {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ token?: string }>;
}

/**
 * #965 finding 1 — this GET render must never mutate registration state
 * (see `verify-email-client.tsx`'s doc comment for the full rationale).
 * This server component only reads the event for display and hands the
 * token off to the client component, which performs the actual
 * verification through a rate-limited, BotID-protected server action.
 */
export default async function VerifyEmailPage({
  params,
  searchParams,
}: PageProps) {
  const { eventSlug } = await params;
  const { token } = await searchParams;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, slug: true },
  });

  return (
    <VerifyEmailClient
      eventSlug={eventSlug}
      eventName={event?.name ?? 'this event'}
      eventExists={!!event}
      token={token?.trim() || null}
    />
  );
}
