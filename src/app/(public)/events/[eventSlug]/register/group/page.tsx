/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import GroupRegistrationClient from "./group-client";

export const dynamic = "force-dynamic";

export default async function GroupRegistrationPage({
  params,
  searchParams,
}: {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ order?: string }>;
}) {
  const { eventSlug } = await params;
  const { order: accessToken } = await searchParams;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      slug: true,
      name: true,
      ticketSaleOpen: true,
      ticketTypes: {
        where: { quantity: { gt: 0 } },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, description: true, price: true },
      },
      discountCodes: {
        where: {
          OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }],
        },
        select: { id: true, code: true },
      },
    },
  });
  if (!event) notFound();
  const groupOrder = accessToken
    ? await prisma.groupOrder.findFirst({
        where: { accessToken, eventId: event.id },
        select: {
          accessToken: true,
          purchaserEmail: true,
          quantity: true,
          amountCents: true,
          paymentMethod: true,
          paymentStatus: true,
          status: true,
          claimExpiresAt: true,
          ticketType: { select: { name: true } },
          ticketOrder: {
            select: { invoice: { select: { accessToken: true } } },
          },
          seats: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              claimToken: true,
              inviteEmail: true,
              claimedAt: true,
              revokedAt: true,
              registration: {
                select: { firstName: true, lastName: true, email: true },
              },
            },
          },
        },
      })
    : null;
  return (
    <GroupRegistrationClient
      event={event}
      groupOrder={groupOrder ? JSON.parse(JSON.stringify(groupOrder)) : null}
    />
  );
}
