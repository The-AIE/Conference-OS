/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { requireEventPermission } from "@/lib/event-permission";
import {
  getBeehiivApiKeyStatus,
  getBeehiivEnvConnectionStatus,
} from "@/lib/esp/beehiiv-connection";
import {
  buildSourceFieldCatalog,
  CUSTOM_QUESTION_MAPPING_ENABLED,
  parseStoredFieldMappings,
} from "@/lib/esp/field-mapping";
import {
  defaultCfpSubmissionTags,
  parseCfpSubmissionTags,
} from "@/lib/esp/cfp-submission-tags";
import { reconstructSignupRoutingConfig } from "@/lib/esp/signup-routing";
import { resolveBeehiivSubscribeTarget } from "@/lib/esp/newsletter-subscribe";
import { BeehiivProvider } from "@/lib/esp/providers/beehiiv";
import type { BeehiivSignupFlowSummary } from "@/lib/esp/providers/beehiiv";
import { resolveEspBinding } from "@/lib/site-integration-settings";
import EspDashboard from "./esp-dashboard";

/** Only Beehiiv has a configurable field-mapping engine today (#80). */
const FIELD_MAPPING_INTEGRATION_ID = "beehiiv";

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

/**
 * Per-event ESP sync dashboard (#728 / #658).
 *
 * Platform credentials are env-gated (global). Provider/list binding is
 * deployment-wide on SiteIntegrationSettings — this page shows that binding
 * read-only and still owns per-event field mapping, signup routing, and bulk
 * sync. Access is admin-only.
 */
export default async function EspPage(props: EspPageProps) {
  const params = await props.params;
  // Fail closed: non-admins (including demo preview) must not reach ESP.
  await requireEventPermission("event:manage", { eventSlug: params.slug });

  // Fetch event with legacy ESP columns (fallback) and sync stats
  const event = await prisma.event.findUnique({
    where: { slug: params.slug },
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      timezone: true,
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

  const siteBinding = await resolveEspBinding({
    eventFallback: {
      espEnabled: event.espEnabled,
      espProvider: event.espProvider,
      espListId: event.espListId,
    },
  });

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

  // Configurable field-mapping (#80): the event's own active custom
  // registration questions plus static fields, and any already-saved
  // mapping rules (defensively parsed — a stale rule pointing at a since-
  // deleted question is silently dropped, never crashes this page).
  const [questions, fieldMappingIntegration] = await Promise.all([
    prisma.registrationQuestion.findMany({
      where: { eventId: event.id, active: true },
      orderBy: { displayOrder: "asc" },
      select: { id: true, label: true },
    }),
    prisma.eventIntegration.findUnique({
      where: {
        eventId_integrationId: {
          eventId: event.id,
          integrationId: FIELD_MAPPING_INTEGRATION_ID,
        },
      },
      select: { config: true },
    }),
  ]);
  // Permanently disabled (issue #989) — see
  // CUSTOM_QUESTION_MAPPING_ENABLED's doc comment in field-mapping.ts.
  const sourceFields = buildSourceFieldCatalog(
    CUSTOM_QUESTION_MAPPING_ENABLED ? questions : [],
  );
  const allowedSourceKeys = new Set(sourceFields.map((f) => f.key));
  const rawMappings = (
    fieldMappingIntegration?.config as Record<string, unknown> | null
  )?.fieldMappings;
  const initialFieldMappings = parseStoredFieldMappings(
    rawMappings,
    allowedSourceKeys,
  );

  // Onboarding entry-point routing (#79): same EventIntegration(beehiiv)
  // row as the field-mapping engine above, so reuse the fetch already
  // made — no extra query for the stored value.
  const storedSignupRouting = reconstructSignupRoutingConfig(
    (fieldMappingIntegration?.config as Record<string, unknown> | null)
      ?.signupRouting,
  );
  const initialSelectedFlowId =
    storedSignupRouting?.newsletterBoxSignupFlowId ?? null;
  const initialSelectedRegistrationFlowId =
    storedSignupRouting?.registrationSignupFlowId ?? null;

  const initialCfpSubmissionTags =
    parseCfpSubmissionTags(
      (fieldMappingIntegration?.config as Record<string, unknown> | null)
        ?.cfpSubmissionTags,
    ) ?? [];
  const cfpSubmissionTagDefault =
    event.startDate instanceof Date && !Number.isNaN(event.startDate.getTime())
      ? defaultCfpSubmissionTags(event.startDate, event.timezone)[0]
      : "";

  const signupRoutingTarget = resolveBeehiivSubscribeTarget({
    slug: event.slug,
    ...siteBinding,
  });
  let signupFlows: BeehiivSignupFlowSummary[] = [];
  let signupFlowsError: string | undefined;
  if (signupRoutingTarget) {
    try {
      const provider = new BeehiivProvider({
        publicationId: signupRoutingTarget.publicationId,
      });
      signupFlows = await provider.listSignupFlows();
    } catch (error) {
      signupFlowsError =
        error instanceof Error
          ? error.message
          : "Failed to load Beehiiv signup flows";
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          Platform admin · ESP
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">{event.name}</h1>
        <p className="text-gray-400">
          Per-event sync, field mapping, signup routing, and CFP submission
          tags. Provider and list
          ID are deployment-wide — edit under{" "}
          <Link
            href="/organizer/admin/esp"
            className="text-blue-400 hover:text-blue-300"
          >
            Site Admin → ESP
          </Link>
          .
        </p>
      </div>

      <EspDashboard
        event={{
          id: event.id,
          slug: event.slug,
          name: event.name,
          espEnabled: siteBinding.espEnabled,
          espProvider: siteBinding.espProvider,
          espListId: siteBinding.espListId,
        }}
        stats={{
          totalRegistrations,
          syncedRegistrations,
          unsyncedRegistrations,
        }}
        recentSyncs={recentSyncs}
        apiKeyConfigured={apiKeyStatus.configured}
        apiKeyLabel={apiKeyStatus.label}
        initialConnectionStatus={initialConnectionStatus}
        sourceFields={sourceFields}
        initialFieldMappings={initialFieldMappings}
        signupRoutingConnected={Boolean(signupRoutingTarget)}
        signupFlows={signupFlows}
        initialSelectedSignupFlowId={initialSelectedFlowId}
        initialSelectedRegistrationFlowId={initialSelectedRegistrationFlowId}
        signupFlowsError={signupFlowsError}
        initialCfpSubmissionTags={initialCfpSubmissionTags}
        cfpSubmissionTagDefault={cfpSubmissionTagDefault}
      />
    </div>
  );
}
