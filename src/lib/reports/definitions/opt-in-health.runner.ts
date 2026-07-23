/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { normalizePhone } from "@/lib/twilio";
import {
  aggregateChannelBounces,
  buildOptInHealthRows,
  buildOptInPeople,
} from "../comms-report-rows";
import { finalize } from "../runner-utils";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async ({ eventId, filters }) => {
  const channelFilter = filters.channel || undefined;
  const categoryFilter = filters.category || undefined;

  const [registrations, bounceRecipients] = await Promise.all([
    prisma.registration.findMany({
      where: { eventId, status: { not: "CANCELLED" } },
      select: {
        email: true,
        phone: true,
        smsConsent: true,
      },
    }),
    // Channel bounce rates from all event broadcasts (not N+1 per person).
    prisma.broadcastRecipient.findMany({
      where: { broadcast: { eventId } },
      select: { channel: true, status: true },
    }),
  ]);

  if (registrations.length === 0) {
    return finalize([]);
  }

  const people = buildOptInPeople(
    registrations,
    (phone) => normalizePhone(phone) !== null
  );
  if (people.size === 0) {
    return finalize([]);
  }

  const emails = [...people.keys()];
  const prefRows = await prisma.commPreference.findMany({
    where: {
      email: { in: emails },
      ...(channelFilter ? { channel: channelFilter } : {}),
      ...(categoryFilter ? { category: categoryFilter } : {}),
    },
    select: {
      email: true,
      channel: true,
      category: true,
      optedIn: true,
    },
  });

  const rows = buildOptInHealthRows({
    people,
    prefs: prefRows,
    bounceStats: aggregateChannelBounces(bounceRecipients),
    channelFilter,
    categoryFilter,
  });

  return finalize(rows);
};

export default runner;
