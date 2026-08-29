/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { prisma } from "@/lib/db";

export async function listEventCrmTags(eventId: string) {
  return prisma.crmTag.findMany({
    where: { eventId },
    orderBy: { name: "asc" },
    select: { id: true, name: true, color: true },
  });
}
