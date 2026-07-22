/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { requireAdminOrDemoEvent } from "@/lib/auth";
import {
  getBeehiivApiKeyStatus,
  getBeehiivEnvConnectionStatus,
} from "@/lib/esp/beehiiv-connection";
import EspDashboard from "./esp-dashboard";

export const dynamic = "force-dynamic";

interface EspPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export async function generateMetadata(props: EspPageProps) {
  const params = await props.params;
  const event = await prisma.event.findUnique({
    where: { slug: params.slug },
    select: { name: true },
  });

  return {
    title: event ? `ESP Integration - ${event.name}` : "ESP Integration",
  };
}

export default async function EspPage(props: EspPageProps) {
  const params = await props.params;
  await requireAdminOrDemoEvent(params.slug);

  // Fetch event with ESP configuration and sync stats
  const event = await prisma.event.findUnique({
    where: { slug: params.slug },
    select: {
      id: true,
      name: true,
      slug: true,
      espEnabled: true,
      espProvider: true,
      espListId: true,
      registrations: {
        select: {
          id: true,
          espSynced: true,
        },
      },
    },
  });

  if (!event) {
    notFound();
  }

  // Calculate sync statistics
  const totalRegistrations = event.registrations.length;
  const syncedRegistrations = event.registrations.filter(
    (r) => r.espSynced,
  ).length;
  const unsyncedRegistrations = totalRegistrations - syncedRegistrations;

  // Fetch recent sync logs (eventId is the Event cuid FK, not the slug)
  const recentSyncs = await prisma.espSync.findMany({
    where: { eventId: event.id },
    orderBy: { syncedAt: "desc" },
    take: 10,
    select: {
      id: true,
      recordType: true,
      recordId: true,
      status: true,
      errorMessage: true,
      syncedAt: true,
    },
  });

  // Env-gated key status only — never pass or render the key value.
  const apiKeyStatus = getBeehiivApiKeyStatus();
  const initialConnectionStatus = getBeehiivEnvConnectionStatus();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-white">{event.name}</h1>
        <p className="text-gray-400">Email Service Provider Integration</p>
      </div>

      <EspDashboard
        event={{
          id: event.id,
          slug: event.slug,
          name: event.name,
          espEnabled: event.espEnabled,
          espProvider: event.espProvider,
          espListId: event.espListId,
        }}
        stats={{
          totalRegistrations,
          syncedRegistrations,
          unsyncedRegistrations,
        }}
        recentSyncs={recentSyncs}
        apiKeyConfigured={apiKeyStatus.configured}
        apiKeyLabel={apiKeyStatus.label}
        initialConnectionStatus={initialConnectionStatus}/>
    </div>
  );
}
