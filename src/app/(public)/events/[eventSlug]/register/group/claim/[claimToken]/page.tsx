/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import ClaimSeatClient from "./claim-client";

export const dynamic = "force-dynamic";

export default async function ClaimSeatPage({
  params,
}: {
  params: Promise<{ eventSlug: string; claimToken: string }>;
}) {
  const { eventSlug, claimToken } = await params;
  const seat = await prisma.groupSeat.findUnique({
    where: { claimToken },
    select: {
      claimToken: true,
      claimedAt: true,
      revokedAt: true,
      groupOrder: {
        select: {
          status: true,
          paymentStatus: true,
          claimExpiresAt: true,
          ticketTypeId: true,
          event: {
            select: {
              id: true,
              slug: true,
              name: true,
              registrationQuestions: {
                where: { active: true },
                orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
              },
            },
          },
          ticketType: { select: { name: true } },
        },
      },
    },
  });
  if (!seat || seat.groupOrder.event.slug !== eventSlug) notFound();
  return <ClaimSeatClient seat={JSON.parse(JSON.stringify(seat))} />;
}
