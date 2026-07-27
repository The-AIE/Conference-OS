/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { isLumaConfigured, LUMA_INTEGRATION_ID, parseLumaEventConfig } from '@/lib/luma';
import { getRegistrationPage } from '@/lib/ticketing-data-server';
import {
  parseRegistrationQuery,
  type SearchParamsRecord,
} from '@/lib/ticketing-query';
import { cleanupExpiredPendingRegistrations } from '@/app/(public)/events/[eventSlug]/register/inventory';
import { TicketingNav } from '../ticketing-ui';
import RegistrationsManagerClient from './registrations-manager';

export default async function RegistrationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SearchParamsRecord>;
}) {
  const [{ slug }, rawQuery] = await Promise.all([params, searchParams]);
  await requireAdminOrDemoEvent(slug);
  const query = parseRegistrationQuery(rawQuery);
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true },
  });
  if (!event) notFound();

  await cleanupExpiredPendingRegistrations({ eventId: event.id });
  const [
    registrationPage,
    ticketTypes,
    registrationQuestions,
    invoiceOrders,
    selectedCode,
    lumaIntegration,
  ] = await Promise.all([
      getRegistrationPage(event.id, query),
      prisma.ticketType.findMany({
        where: { eventId: event.id },
        select: { id: true, name: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.registrationQuestion.findMany({
        where: { eventId: event.id },
        orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      prisma.ticketOrder.findMany({
        where: { eventId: event.id, paymentMethod: 'INVOICE' },
        include: {
          invoice: true,
          registrations: { select: { id: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      query.codeId
        ? prisma.discountCode.findFirst({
            where: { id: query.codeId, eventId: event.id },
            select: { id: true, code: true },
          })
        : Promise.resolve(null),
      prisma.eventIntegration.findUnique({
        where: {
          eventId_integrationId: {
            eventId: event.id,
            integrationId: LUMA_INTEGRATION_ID,
          },
        },
        select: { enabled: true, config: true },
      }),
    ]);

  const lumaConfig = parseLumaEventConfig(
    lumaIntegration?.config &&
      typeof lumaIntegration.config === 'object' &&
      !Array.isArray(lumaIntegration.config)
      ? Object.fromEntries(
          Object.entries(lumaIntegration.config as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        )
      : null
  );
  const lumaImportAvailable = Boolean(
    isLumaConfigured() &&
      lumaIntegration?.enabled &&
      lumaConfig.lumaEventId &&
      ticketTypes.length > 0
  );

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">{event.name}</h1>
          <p className="text-gray-400">Ticketing</p>
        </header>
        <TicketingNav slug={slug} active="registrations" />
        <RegistrationsManagerClient
          event={event}
          slug={slug}
          page={registrationPage}
          query={query}
          selectedCode={selectedCode}
          ticketTypes={ticketTypes}
          registrationQuestions={registrationQuestions}
          invoiceOrders={invoiceOrders}
          stripeConfigured={Boolean(process.env.STRIPE_SECRET_KEY)}
          lumaImportAvailable={lumaImportAvailable}
        />
      </div>
    </div>
  );
}
