/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getDiscountCodePage } from '@/lib/ticketing-data-server';
import {
  parseDiscountCodeQuery,
  type SearchParamsRecord,
} from '@/lib/ticketing-query';
import { TicketingNav } from '../ticketing-ui';
import DiscountCodesManagerClient from './discount-codes-manager';

export default async function DiscountCodesPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SearchParamsRecord>;
}) {
  const [{ slug }, rawQuery] = await Promise.all([params, searchParams]);
  await requireAdminOrDemoEvent(slug);
  const query = parseDiscountCodeQuery(rawQuery);
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true },
  });
  if (!event) notFound();

  const codePage = await getDiscountCodePage(event.id, query);

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">{event.name}</h1>
          <p className="text-gray-400">Ticketing</p>
        </header>
        <TicketingNav slug={slug} active="discount-codes" />
        <DiscountCodesManagerClient
          event={event}
          slug={slug}
          page={codePage}
          query={query}/>
      </div>
    </div>
  );
}
