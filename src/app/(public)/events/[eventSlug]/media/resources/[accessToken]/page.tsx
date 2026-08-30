/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { notFound } from 'next/navigation';
import {
  assembleEventPressKit,
  resolveMediaResourcesAccess,
} from '@/lib/media-resources-server';
import { MEDIA_RESOURCES_ROBOTS } from '@/lib/media-resources';
import { MediaResourcesView } from './media-resources-view';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Media resources',
  robots: MEDIA_RESOURCES_ROBOTS,
  referrer: 'no-referrer' as const,
};

interface MediaResourcesPageProps {
  params: Promise<{ eventSlug: string; accessToken: string }>;
}

export default async function MediaResourcesPage({
  params,
}: MediaResourcesPageProps) {
  const { eventSlug, accessToken } = await params;
  const access = await resolveMediaResourcesAccess({ eventSlug, accessToken });
  if (!access.ok) {
    notFound();
  }

  const kit = await assembleEventPressKit(access.registration.eventId);
  if (!kit) {
    notFound();
  }

  return (
    <MediaResourcesView
      kit={kit}
      accessToken={accessToken}
      outlet={access.registration.outlet}
    />
  );
}
