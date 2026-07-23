/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { prisma } from "@/lib/db";
import {
  getCrmAdapter,
  type CrmAdapter,
  type CrmPushResult,
  type CrmRecordType,
} from "@/lib/crm/adapter";
import { parseStoredIntegrationConfig } from "@/lib/integrations/config-fields";

export const CRM_PROVIDER_MONDAY = "monday";

export type CrmSyncRecordTypeChoice = "registration" | "sponsor";

export interface CrmSyncItemResult {
  success: boolean;
  recordId: string;
  recordType: string;
  crmRecordId?: string;
  error?: string;
  skipped?: boolean;
}

export interface CrmBulkSyncResult {
  total: number;
  synced: number;
  failed: number;
  skipped: number;
  errors: Array<{ recordId: string; recordType: string; error: string }>;
}

interface MondayEventConfig {
  enabled: boolean;
  boardId: string | null;
  sponsorsBoardId: string | null;
  registrationsBoardId: string | null;
}

async function loadMondayEventConfig(eventId: string): Promise<MondayEventConfig> {
  const row = await prisma.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId,
        integrationId: CRM_PROVIDER_MONDAY,
      },
    },
    select: {
      enabled: true,
      config: true,
    },
  });

  const config = parseStoredIntegrationConfig(row?.config);
  return {
    enabled: row?.enabled === true,
    boardId: config.boardId?.trim() || process.env.MONDAY_BOARD_ID?.trim() || null,
    sponsorsBoardId: config.sponsorsBoardId?.trim() || null,
    registrationsBoardId:
      config.registrationsBoardId?.trim() || config.boardId?.trim() || null,
  };
}

function resolveBoardId(
  recordType: CrmSyncRecordTypeChoice,
  config: MondayEventConfig,
): string | null {
  if (recordType === "sponsor") {
    return config.sponsorsBoardId || config.boardId;
  }
  return config.registrationsBoardId || config.boardId;
}

/**
 * Idempotency: a successful push for the same (eventId, provider, recordId)
 * is not re-pushed. Failed rows do not block a retry.
 */
export async function findSuccessfulCrmSync(params: {
  eventId: string;
  provider: string;
  recordId: string;
}): Promise<{ id: string; crmRecordId: string | null } | null> {
  const existing = await prisma.crmSync.findFirst({
    where: {
      eventId: params.eventId,
      provider: params.provider,
      recordId: params.recordId,
      status: "SUCCESS",
    },
    orderBy: { syncedAt: "desc" },
    select: { id: true, crmRecordId: true },
  });
  return existing;
}

async function writeCrmSync(params: {
  eventId: string;
  provider: string;
  direction: "push" | "pull";
  recordType: string;
  recordId: string;
  crmRecordId?: string | null;
  status: "SUCCESS" | "FAILED" | "SKIPPED";
  errorMessage?: string | null;
}): Promise<void> {
  await prisma.crmSync.create({
    data: {
      eventId: params.eventId,
      provider: params.provider,
      direction: params.direction,
      recordType: params.recordType,
      recordId: params.recordId,
      crmRecordId: params.crmRecordId ?? null,
      status: params.status,
      errorMessage: params.errorMessage ?? null,
    },
  });
}

async function pushWithIdempotency(params: {
  adapter: CrmAdapter;
  eventId: string;
  provider: string;
  recordType: CrmRecordType;
  recordId: string;
  name: string;
  email?: string;
  fields?: Record<string, string | number | boolean | null | undefined>;
  boardId: string;
}): Promise<CrmSyncItemResult> {
  const existing = await findSuccessfulCrmSync({
    eventId: params.eventId,
    provider: params.provider,
    recordId: params.recordId,
  });

  if (existing) {
    return {
      success: true,
      recordId: params.recordId,
      recordType: params.recordType,
      crmRecordId: existing.crmRecordId ?? undefined,
      skipped: true,
    };
  }

  let pushResult: CrmPushResult;
  try {
    pushResult = await params.adapter.push({
      eventId: params.eventId,
      recordType: params.recordType,
      recordId: params.recordId,
      name: params.name,
      email: params.email,
      fields: params.fields,
      boardId: params.boardId,
    });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown CRM push error";
    await writeCrmSync({
      eventId: params.eventId,
      provider: params.provider,
      direction: "push",
      recordType: params.recordType,
      recordId: params.recordId,
      status: "FAILED",
      errorMessage,
    });
    return {
      success: false,
      recordId: params.recordId,
      recordType: params.recordType,
      error: errorMessage,
    };
  }

  if (pushResult.skipped && !pushResult.success) {
    // Not configured / soft skip — do not pollute CrmSync with FAILED rows.
    return {
      success: false,
      recordId: params.recordId,
      recordType: params.recordType,
      error: pushResult.error,
      skipped: true,
    };
  }

  if (!pushResult.success) {
    await writeCrmSync({
      eventId: params.eventId,
      provider: params.provider,
      direction: "push",
      recordType: params.recordType,
      recordId: params.recordId,
      status: "FAILED",
      errorMessage: pushResult.error ?? "CRM push failed",
    });
    return {
      success: false,
      recordId: params.recordId,
      recordType: params.recordType,
      error: pushResult.error ?? "CRM push failed",
    };
  }

  await writeCrmSync({
    eventId: params.eventId,
    provider: params.provider,
    direction: "push",
    recordType: params.recordType,
    recordId: params.recordId,
    crmRecordId: pushResult.crmRecordId ?? null,
    status: "SUCCESS",
  });

  return {
    success: true,
    recordId: params.recordId,
    recordType: params.recordType,
    crmRecordId: pushResult.crmRecordId,
  };
}

/**
 * Push a single registration to the configured CRM provider (default Monday).
 * Idempotent on (eventId, provider, recordId) for SUCCESS rows.
 */
export async function pushRegistrationToCrm(
  registrationId: string,
  provider: string = CRM_PROVIDER_MONDAY,
): Promise<CrmSyncItemResult> {
  const registration = await prisma.registration.findUnique({
    where: { id: registrationId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      organization: true,
      jobTitle: true,
      eventId: true,
      event: {
        select: { id: true, slug: true, name: true },
      },
      ticketType: {
        select: { name: true },
      },
    },
  });

  if (!registration) {
    return {
      success: false,
      recordId: registrationId,
      recordType: "registration",
      error: "Registration not found",
    };
  }

  const eventConfig = await loadMondayEventConfig(registration.eventId);
  if (provider === CRM_PROVIDER_MONDAY && !eventConfig.enabled) {
    return {
      success: false,
      recordId: registrationId,
      recordType: "registration",
      error: "Monday.com integration is disabled for this event",
      skipped: true,
    };
  }

  const boardId = resolveBoardId("registration", eventConfig);
  if (!boardId) {
    return {
      success: false,
      recordId: registrationId,
      recordType: "registration",
      error:
        "Monday.com board id is not configured (set boardId / registrationsBoardId)",
      skipped: true,
    };
  }

  const adapter = await getCrmAdapter(provider, { defaultBoardId: boardId });
  if (!adapter) {
    return {
      success: false,
      recordId: registrationId,
      recordType: "registration",
      error: `CRM provider ${provider} is not available`,
    };
  }

  if (!adapter.isConfigured()) {
    return {
      success: false,
      recordId: registrationId,
      recordType: "registration",
      error: "CRM provider is not configured (missing API token)",
      skipped: true,
    };
  }

  const name =
    `${registration.firstName} ${registration.lastName}`.trim() ||
    registration.email;

  return pushWithIdempotency({
    adapter,
    eventId: registration.eventId,
    provider: adapter.provider,
    recordType: "registration",
    recordId: registration.id,
    name,
    email: registration.email,
    fields: {
      email: registration.email,
      first_name: registration.firstName,
      last_name: registration.lastName,
      organization: registration.organization ?? "",
      job_title: registration.jobTitle ?? "",
      ticket_type: registration.ticketType.name,
      event_slug: registration.event.slug,
      event_name: registration.event.name,
      conference_os_record_id: registration.id,
      conference_os_record_type: "registration",
    },
    boardId,
  });
}

/**
 * Push a single event sponsor (deal-like) to the configured CRM.
 * Idempotent on (eventId, provider, recordId) for SUCCESS rows.
 */
export async function pushSponsorToCrm(
  eventSponsorId: string,
  provider: string = CRM_PROVIDER_MONDAY,
): Promise<CrmSyncItemResult> {
  const eventSponsor = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: {
      id: true,
      eventId: true,
      paid: true,
      boothNumber: true,
      notes: true,
      event: {
        select: { id: true, slug: true, name: true },
      },
      sponsor: {
        select: {
          companyName: true,
          contactName: true,
          contactEmail: true,
          contactPhone: true,
          website: true,
        },
      },
      tier: {
        select: { name: true },
      },
    },
  });

  if (!eventSponsor) {
    return {
      success: false,
      recordId: eventSponsorId,
      recordType: "sponsor",
      error: "Event sponsor not found",
    };
  }

  const eventConfig = await loadMondayEventConfig(eventSponsor.eventId);
  if (provider === CRM_PROVIDER_MONDAY && !eventConfig.enabled) {
    return {
      success: false,
      recordId: eventSponsorId,
      recordType: "sponsor",
      error: "Monday.com integration is disabled for this event",
      skipped: true,
    };
  }

  const boardId = resolveBoardId("sponsor", eventConfig);
  if (!boardId) {
    return {
      success: false,
      recordId: eventSponsorId,
      recordType: "sponsor",
      error:
        "Monday.com board id is not configured (set boardId / sponsorsBoardId)",
      skipped: true,
    };
  }

  const adapter = await getCrmAdapter(provider, { defaultBoardId: boardId });
  if (!adapter) {
    return {
      success: false,
      recordId: eventSponsorId,
      recordType: "sponsor",
      error: `CRM provider ${provider} is not available`,
    };
  }

  if (!adapter.isConfigured()) {
    return {
      success: false,
      recordId: eventSponsorId,
      recordType: "sponsor",
      error: "CRM provider is not configured (missing API token)",
      skipped: true,
    };
  }

  const company = eventSponsor.sponsor.companyName;
  const name = company || eventSponsor.sponsor.contactName || eventSponsor.id;

  return pushWithIdempotency({
    adapter,
    eventId: eventSponsor.eventId,
    provider: adapter.provider,
    recordType: "sponsor",
    recordId: eventSponsor.id,
    name,
    email: eventSponsor.sponsor.contactEmail,
    fields: {
      email: eventSponsor.sponsor.contactEmail,
      company: company,
      contact_name: eventSponsor.sponsor.contactName,
      contact_phone: eventSponsor.sponsor.contactPhone ?? "",
      website: eventSponsor.sponsor.website ?? "",
      tier: eventSponsor.tier.name,
      paid: eventSponsor.paid,
      booth_number: eventSponsor.boothNumber ?? "",
      event_slug: eventSponsor.event.slug,
      event_name: eventSponsor.event.name,
      conference_os_record_id: eventSponsor.id,
      conference_os_record_type: "sponsor",
    },
    boardId,
  });
}

/**
 * Bulk-push registrations and/or sponsors for an event.
 * Organizer chooses `recordTypes`. Idempotent per record.
 */
export async function bulkPushEventToCrm(
  eventSlug: string,
  options: {
    recordTypes: CrmSyncRecordTypeChoice[];
    provider?: string;
  },
): Promise<CrmBulkSyncResult> {
  const provider = options.provider ?? CRM_PROVIDER_MONDAY;
  const recordTypes = Array.from(
    new Set(
      (options.recordTypes ?? []).filter(
        (t): t is CrmSyncRecordTypeChoice =>
          t === "registration" || t === "sponsor",
      ),
    ),
  );

  const empty: CrmBulkSyncResult = {
    total: 0,
    synced: 0,
    failed: 0,
    skipped: 0,
    errors: [],
  };

  if (recordTypes.length === 0) {
    return {
      ...empty,
      errors: [
        {
          recordId: "",
          recordType: "",
          error: "Select at least one record type (registration or sponsor)",
        },
      ],
    };
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, slug: true },
  });

  if (!event) {
    return {
      ...empty,
      errors: [{ recordId: "", recordType: "", error: "Event not found" }],
    };
  }

  const result: CrmBulkSyncResult = {
    total: 0,
    synced: 0,
    failed: 0,
    skipped: 0,
    errors: [],
  };

  if (recordTypes.includes("registration")) {
    const registrations = await prisma.registration.findMany({
      where: { eventId: event.id },
      select: { id: true },
    });
    for (const registration of registrations) {
      result.total += 1;
      const item = await pushRegistrationToCrm(registration.id, provider);
      if (item.success && item.skipped) {
        result.skipped += 1;
      } else if (item.success) {
        result.synced += 1;
      } else if (item.skipped) {
        result.skipped += 1;
        if (item.error) {
          result.errors.push({
            recordId: item.recordId,
            recordType: item.recordType,
            error: item.error,
          });
        }
      } else {
        result.failed += 1;
        result.errors.push({
          recordId: item.recordId,
          recordType: item.recordType,
          error: item.error ?? "Unknown error",
        });
      }
    }
  }

  if (recordTypes.includes("sponsor")) {
    const sponsors = await prisma.eventSponsor.findMany({
      where: { eventId: event.id },
      select: { id: true },
    });
    for (const sponsor of sponsors) {
      result.total += 1;
      const item = await pushSponsorToCrm(sponsor.id, provider);
      if (item.success && item.skipped) {
        result.skipped += 1;
      } else if (item.success) {
        result.synced += 1;
      } else if (item.skipped) {
        result.skipped += 1;
        if (item.error) {
          result.errors.push({
            recordId: item.recordId,
            recordType: item.recordType,
            error: item.error,
          });
        }
      } else {
        result.failed += 1;
        result.errors.push({
          recordId: item.recordId,
          recordType: item.recordType,
          error: item.error ?? "Unknown error",
        });
      }
    }
  }

  return result;
}
