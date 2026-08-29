/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import { eventPageTitle } from '@/lib/page-title';
import {
  buildCampaignRegisterHref,
  parseCampaignLandingSections,
} from '@/lib/campaign-landing-page';
import { CampaignLandingView } from './campaign-landing-view';

interface CampaignLandingPageProps {
  params: Promise<{
    eventSlug: string;
    pageSlug: string;
  }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

async function loadPublishedCampaignLanding(
  eventSlug: string,
  pageSlug: string,
) {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) return null;

  const page = await prisma.campaignLandingPage.findUnique({
    where: {
      eventId_slug: { eventId: event.id, slug: pageSlug },
    },
    select: {
      id: true,
      title: true,
      audienceLabel: true,
      status: true,
      sections: true,
    },
  });
  if (!page || page.status !== 'PUBLISHED') return null;

  return { event, page };
}

export async function generateMetadata({ params }: CampaignLandingPageProps) {
  const { eventSlug, pageSlug } = await params;
  const data = await loadPublishedCampaignLanding(eventSlug, pageSlug);
  if (!data) return { title: 'Page not found' };
  return {
    title: eventPageTitle(data.page.title, data.event.name),
    description: data.page.audienceLabel
      ? `${data.page.audienceLabel} — ${data.event.name}`
      : data.page.title,
  };
}

export default async function CampaignLandingPublicPage({
  params,
  searchParams,
}: CampaignLandingPageProps) {
  const { eventSlug, pageSlug } = await params;
  const resolvedSearch = searchParams ? await searchParams : {};
  const data = await loadPublishedCampaignLanding(eventSlug, pageSlug);
  if (!data) notFound();

  const sections = parseCampaignLandingSections(data.page.sections);
  const registerHref = buildCampaignRegisterHref(eventSlug, resolvedSearch);

  return (
    <CampaignLandingView
      eventName={data.event.name}
      eventSlug={data.event.slug}
      title={data.page.title}
      audienceLabel={data.page.audienceLabel}
      sections={sections}
      registerHref={registerHref}
    />
  );
}
