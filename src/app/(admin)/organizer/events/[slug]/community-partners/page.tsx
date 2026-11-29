/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { listCommunityPartners } from '@/lib/community-partners';
import { listLinkableDiscountCodes } from '@/lib/partner-discount-code-server';
import CommunityPartnersManager from './community-partners-manager';

interface CommunityPartnersPageProps {
  params: Promise<{ slug: string }>;
}

export default async function CommunityPartnersPage({
  params,
}: CommunityPartnersPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const [partners, discountCodes] = await Promise.all([
    listCommunityPartners(event.id),
    listLinkableDiscountCodes(event.id),
  ]);

  return (
    <CommunityPartnersManager
      eventId={event.id}
      slug={event.slug}
      eventName={event.name}
      partners={partners}
      discountCodes={discountCodes}
    />
  );
}
