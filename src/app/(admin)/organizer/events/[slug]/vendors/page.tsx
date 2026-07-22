/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import VendorsManager from './vendors-manager';

interface VendorsPageProps {
  params: Promise<{ slug: string }>;
}

export default async function VendorsPage({ params }: VendorsPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const vendors = await prisma.vendor.findMany({
    where: { eventId: event.id },
    orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      name: true,
      contactName: true,
      contactEmail: true,
      contactPhone: true,
      website: true,
      quoteAmountCents: true,
      quoteReference: true,
      quoteUrl: true,
      notes: true,
      _count: { select: { expenses: true } },
    },
  });

  return (
    <VendorsManager
      eventId={event.id}
      slug={event.slug}
      eventName={event.name}
      vendors={vendors.map((v) => ({
        id: v.id,
        name: v.name,
        contactName: v.contactName,
        contactEmail: v.contactEmail,
        contactPhone: v.contactPhone,
        website: v.website,
        quoteAmountCents: v.quoteAmountCents,
        quoteReference: v.quoteReference,
        quoteUrl: v.quoteUrl,
        notes: v.notes,
        expenseCount: v._count.expenses,
      }))}
    />
  );
}
