/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { permanentRedirect } from 'next/navigation';

interface SessionsPageProps {
  params: Promise<{ eventSlug: string }>;
}

/**
 * Legacy Sessions listing (#719).
 *
 * Schedule is the single public entry point for session listings. Keep this
 * route so bookmarked / linked `/sessions` URLs still resolve — they permanently
 * redirect to `/schedule`. Mirrors the next.config + LEGACY_PATH_REDIRECTS
 * entries so soft navigations and hard loads both land on Schedule.
 */
export default async function SessionsPage({ params }: SessionsPageProps) {
  const { eventSlug } = await params;
  permanentRedirect(`/events/${eventSlug}/schedule`);
}
