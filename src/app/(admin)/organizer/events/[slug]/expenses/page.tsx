/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getExpenseBoard, getEventPnl } from '@/lib/services/expenses';
import { notFound } from 'next/navigation';
import ExpensesManager from './expenses-manager';

interface ExpensesPageProps {
  params: Promise<{ slug: string }>;
}

export default async function ExpensesPage({ params }: ExpensesPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const [board, pnl, vendors] = await Promise.all([
    getExpenseBoard(event.id),
    getEventPnl(event.id),
    prisma.vendor.findMany({
      where: { eventId: event.id },
      orderBy: [{ name: 'asc' }],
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
      },
    }),
  ]);

  return (
    <ExpensesManager
      eventId={event.id}
      slug={event.slug}
      vendors={vendors}
      categories={board.categories.map((category) => ({
        id: category.id,
        name: category.name,
        description: category.description,
        displayOrder: category.displayOrder,
        items: category.items.map((item) => ({
          id: item.id,
          categoryId: item.categoryId,
          description: item.description,
          vendor: item.vendor,
          vendorId: item.vendorId ?? null,
          vendorRecord: item.vendorRecord
            ? {
                id: item.vendorRecord.id,
                name: item.vendorRecord.name,
                contactName: item.vendorRecord.contactName ?? null,
                contactEmail: item.vendorRecord.contactEmail ?? null,
                contactPhone: item.vendorRecord.contactPhone ?? null,
                website: item.vendorRecord.website ?? null,
                quoteAmountCents: item.vendorRecord.quoteAmountCents ?? null,
                quoteReference: item.vendorRecord.quoteReference ?? null,
                quoteUrl: item.vendorRecord.quoteUrl ?? null,
              }
            : null,
          budgetedCents: item.budgetedCents,
          actualCents: item.actualCents,
          paid: item.paid,
          incurredOn: item.incurredOn
            ? new Date(item.incurredOn).toISOString().slice(0, 10)
            : null,
          notes: item.notes,
          displayOrder: item.displayOrder,
        })),
      }))}
      pnl={pnl}
    />
  );
}
