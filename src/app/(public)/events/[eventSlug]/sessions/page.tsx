/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { permanentRedirect } from 'next/navigation';

interface SessionsPageProps {
  params: Promise<{ eventSlug: string }>;
}

/**
 * Keep bookmarked /sessions URLs working by permanently redirecting to /schedule. Match the
 * configured legacy redirects so both soft navigation and hard loads reach the same listing.
 */
export default async function SessionsPage({ params }: SessionsPageProps) {
  const { eventSlug } = await params;
  permanentRedirect(`/events/${eventSlug}/schedule`);
}
