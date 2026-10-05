/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
