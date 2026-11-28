/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import VerifyEmailClient from './verify-email-client';

interface PageProps {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ token?: string }>;
}

/**
 * Keep GET rendering read-only so fetching the email link cannot verify a registration. Pass the
 * token to the client, which invokes the rate-limited, BotID-protected action after hydration.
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
