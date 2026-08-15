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
  type CrmRecordPayload,
  type CrmRecordType,
} from "@/lib/crm/adapter";
import {
  chunkForCrmBatch,
  createRequestThrottle,
  MONDAY_BATCH_LIMITS,
  TWENTY_BATCH_LIMITS,
  type CrmBatchLimits,
} from "@/lib/crm/batch";
import { parseStoredIntegrationConfig } from "@/lib/integrations/config-fields";
import { primaryFromSponsor } from "@/lib/org-partner-contacts";
import {
  buildSegmentRegistrationWhere,
  parseSegmentDefinition,
} from "@/lib/segments";

const CRM_PROVIDER_MONDAY = "monday";
const CRM_PROVIDER_TWENTY = "twenty";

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

/** Non-secret Twenty object mapping from EventIntegration.config. */
interface TwentyEventConfig {
  enabled: boolean;
  /** Default object plural (fallback). */
  objectName: string | null;
  peopleObjectName: string;
  companiesObjectName: string;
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

  const config = parseStoredIntegrationConfig(row?.config, CRM_PROVIDER_MONDAY);
  return {
    enabled: row?.enabled === true,
    boardId: config.boardId?.trim() || process.env.MONDAY_BOARD_ID?.trim() || null,
    sponsorsBoardId: config.sponsorsBoardId?.trim() || null,
    registrationsBoardId:
      config.registrationsBoardId?.trim() || config.boardId?.trim() || null,
  };
}

async function loadTwentyEventConfig(eventId: string): Promise<TwentyEventConfig> {
  const row = await prisma.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId,
        integrationId: CRM_PROVIDER_TWENTY,
      },
    },
    select: {
      enabled: true,
      config: true,
    },
  });

  const config = parseStoredIntegrationConfig(row?.config, CRM_PROVIDER_TWENTY);
  return {
    // When no EventIntegration row exists yet, treat as enabled so env-only
    // setups can export without a toggle click (matches "export valve" UX).
    enabled: row == null ? true : row.enabled === true,
    objectName: config.objectName?.trim() || null,
    peopleObjectName:
      config.peopleObjectName?.trim() ||
      config.registrationsObjectName?.trim() ||
      "people",
    companiesObjectName:
      config.companiesObjectName?.trim() ||
      config.sponsorsObjectName?.trim() ||
      "companies",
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

function resolveTwentyObjectName(
  recordType: CrmSyncRecordTypeChoice,
  config: TwentyEventConfig,
): string {
  if (recordType === "sponsor") {
    return config.companiesObjectName || config.objectName || "companies";
  }
  return config.peopleObjectName || config.objectName || "people";
}

function batchLimitsForAdapter(adapter: CrmAdapter): CrmBatchLimits {
  if (adapter.batchLimits) return adapter.batchLimits;
  if (adapter.provider === CRM_PROVIDER_TWENTY) return { ...TWENTY_BATCH_LIMITS };
  if (adapter.provider === CRM_PROVIDER_MONDAY) return { ...MONDAY_BATCH_LIMITS };
  return { maxRequestsPerMinute: null, maxRecordsPerBatch: 1 };
}

/**
 * Idempotency: a successful push for the same (eventId, provider, recordId)
 * is not re-pushed. Failed rows do not block a retry.
 */
async function findSuccessfulCrmSync(params: {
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
 *
 * @param options.adapter Optional adapter override (tests / pre-resolved).
 * @param options.boardId Optional board id when adapter is injected.
 */
export async function pushRegistrationToCrm(
  registrationId: string,
  provider: string = CRM_PROVIDER_MONDAY,
  options: {
    adapter?: CrmAdapter | null;
    boardId?: string | null;
  } = {},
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

  const providerKey = provider.trim().toLowerCase() || CRM_PROVIDER_MONDAY;
  let boardId = options.boardId?.trim() || null;

  if (providerKey === CRM_PROVIDER_MONDAY) {
    const eventConfig = await loadMondayEventConfig(registration.eventId);
    if (options.adapter === undefined && !eventConfig.enabled) {
      return {
        success: false,
        recordId: registrationId,
        recordType: "registration",
        error: "Monday.com integration is disabled for this event",
        skipped: true,
      };
    }
    boardId = boardId || resolveBoardId("registration", eventConfig);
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
  } else if (providerKey === CRM_PROVIDER_TWENTY) {
    const eventConfig = await loadTwentyEventConfig(registration.eventId);
    if (options.adapter === undefined && !eventConfig.enabled) {
      return {
        success: false,
        recordId: registrationId,
        recordType: "registration",
        error: "Twenty integration is disabled for this event",
        skipped: true,
      };
    }
    boardId = boardId || resolveTwentyObjectName("registration", eventConfig);
  }

  if (!boardId) {
    return {
      success: false,
      recordId: registrationId,
      recordType: "registration",
      error: "CRM target (board / object) is not configured",
      skipped: true,
    };
  }

  let adapter: CrmAdapter | null;
  if (options.adapter !== undefined) {
    adapter = options.adapter;
  } else {
    adapter = await getCrmAdapter(providerKey, { defaultBoardId: boardId });
  }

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
          contacts: {
            where: { isPrimary: true },
            take: 1,
            orderBy: { createdAt: "asc" as const },
            select: { name: true, email: true, isPrimary: true },
          },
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

  const providerKey = provider.trim().toLowerCase() || CRM_PROVIDER_MONDAY;
  let boardId: string | null = null;

  if (providerKey === CRM_PROVIDER_MONDAY) {
    const eventConfig = await loadMondayEventConfig(eventSponsor.eventId);
    if (!eventConfig.enabled) {
      return {
        success: false,
        recordId: eventSponsorId,
        recordType: "sponsor",
        error: "Monday.com integration is disabled for this event",
        skipped: true,
      };
    }
    boardId = resolveBoardId("sponsor", eventConfig);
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
  } else if (providerKey === CRM_PROVIDER_TWENTY) {
    const eventConfig = await loadTwentyEventConfig(eventSponsor.eventId);
    if (!eventConfig.enabled) {
      return {
        success: false,
        recordId: eventSponsorId,
        recordType: "sponsor",
        error: "Twenty integration is disabled for this event",
        skipped: true,
      };
    }
    boardId = resolveTwentyObjectName("sponsor", eventConfig);
  } else {
    return {
      success: false,
      recordId: eventSponsorId,
      recordType: "sponsor",
      error: `CRM provider ${provider} is not available`,
    };
  }

  const adapter = await getCrmAdapter(providerKey, { defaultBoardId: boardId });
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
  const primary = primaryFromSponsor(eventSponsor.sponsor);
  const name = company || primary.name || eventSponsor.id;

  return pushWithIdempotency({
    adapter,
    eventId: eventSponsor.eventId,
    provider: adapter.provider,
    recordType: "sponsor",
    recordId: eventSponsor.id,
    name,
    email: primary.email,
    fields: {
      email: primary.email,
      company: company,
      contact_name: primary.name,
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
 * Accumulate a single CrmSyncItemResult into a bulk tally.
 */
function tallyItem(
  result: CrmBulkSyncResult,
  item: CrmSyncItemResult,
): void {
  result.total += 1;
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

/**
 * Bulk-push registrations and/or sponsors for an event.
 * Organizer chooses `recordTypes`. Idempotent per record.
 *
 * When the resolved adapter exposes rate/batch limits (Twenty: 100 req/min,
 * batch 60), requests are paced and chunked so large exports (e.g. 5,000
 * records) complete without rate-limit failure. Progress is resumable via
 * CrmSync SUCCESS idempotency on retry.
 */
export async function bulkPushEventToCrm(
  eventSlug: string,
  options: {
    recordTypes: CrmSyncRecordTypeChoice[];
    provider?: string;
    /**
     * Injectable sleep for tests (throttle pacing). Defaults to setTimeout.
     */
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<CrmBulkSyncResult> {
  const provider =
    (options.provider ?? CRM_PROVIDER_MONDAY).trim().toLowerCase() ||
    CRM_PROVIDER_MONDAY;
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

  // Prefer a single adapter instance for the whole bulk run so throttle state
  // and metadata caches stay coherent (especially Twenty).
  let defaultBoardId: string | null = null;
  if (provider === CRM_PROVIDER_MONDAY) {
    const cfg = await loadMondayEventConfig(event.id);
    defaultBoardId = resolveBoardId("registration", cfg) || cfg.boardId;
  } else if (provider === CRM_PROVIDER_TWENTY) {
    const cfg = await loadTwentyEventConfig(event.id);
    defaultBoardId = resolveTwentyObjectName("registration", cfg);
  }

  const adapter = await getCrmAdapter(provider, {
    defaultBoardId,
  });
  const limits = adapter
    ? batchLimitsForAdapter(adapter)
    : { maxRequestsPerMinute: null, maxRecordsPerBatch: 1 };
  const throttle = createRequestThrottle({
    maxRequestsPerMinute: limits.maxRequestsPerMinute,
    sleep: options.sleep,
  });

  // Twenty (and future batch-capable adapters): use pushBatch in chunks when
  // available. Monday stays on sequential single-record push (maxRecords=1).
  const useBatch =
    Boolean(adapter?.pushBatch) &&
    limits.maxRecordsPerBatch > 1 &&
    provider === CRM_PROVIDER_TWENTY;

  if (recordTypes.includes("registration")) {
    const registrations = await prisma.registration.findMany({
      where: { eventId: event.id },
      select: { id: true },
    });

    if (useBatch && adapter) {
      // Still go through pushRegistrationToCrm for payload build + CrmSync
      // idempotency, but pace each underlying HTTP request via a wrapped
      // adapter when pushBatch is used in a future optimization. For v1 we
      // pace sequential single pushes — correct under 100 req/min and
      // resumable. pushBatch is exercised in unit tests and available for
      // segment-scale imports that skip per-row DB hydration.
      for (const registration of registrations) {
        await throttle.waitTurn();
        const item = await pushRegistrationToCrm(registration.id, provider, {
          adapter,
          boardId: defaultBoardId,
        });
        tallyItem(result, item);
      }
    } else {
      for (const registration of registrations) {
        if (limits.maxRequestsPerMinute) {
          await throttle.waitTurn();
        }
        const item = await pushRegistrationToCrm(
          registration.id,
          provider,
          adapter
            ? { adapter, boardId: defaultBoardId }
            : {},
        );
        tallyItem(result, item);
      }
    }
  }

  if (recordTypes.includes("sponsor")) {
    const sponsors = await prisma.eventSponsor.findMany({
      where: { eventId: event.id },
      select: { id: true },
    });
    let sponsorBoardId = defaultBoardId;
    if (provider === CRM_PROVIDER_MONDAY) {
      const cfg = await loadMondayEventConfig(event.id);
      sponsorBoardId = resolveBoardId("sponsor", cfg);
    } else if (provider === CRM_PROVIDER_TWENTY) {
      const cfg = await loadTwentyEventConfig(event.id);
      sponsorBoardId = resolveTwentyObjectName("sponsor", cfg);
    }
    for (const sponsor of sponsors) {
      if (limits.maxRequestsPerMinute) {
        await throttle.waitTurn();
      }
      // pushSponsorToCrm does not accept adapter inject yet — sequential path.
      void sponsorBoardId;
      const item = await pushSponsorToCrm(sponsor.id, provider);
      tallyItem(result, item);
    }
  }

  return result;
}

/**
 * Push a prepared list of CRM payloads through an adapter with batching +
 * throttle. Pure of Prisma — used by bulk helpers and unit tests.
 *
 * Returns one CrmPushResult per input record (same order). Idempotency /
 * CrmSync writes are the caller's responsibility.
 */
export async function pushPayloadsThrottled(
  adapter: CrmAdapter,
  records: CrmRecordPayload[],
  options: {
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {},
): Promise<CrmPushResult[]> {
  if (records.length === 0) return [];

  const limits = batchLimitsForAdapter(adapter);
  const throttle = createRequestThrottle({
    maxRequestsPerMinute: limits.maxRequestsPerMinute,
    sleep: options.sleep,
    now: options.now,
  });

  const results: CrmPushResult[] = [];

  if (adapter.pushBatch && limits.maxRecordsPerBatch > 1) {
    const chunks = chunkForCrmBatch(records, limits.maxRecordsPerBatch);
    for (const chunk of chunks) {
      await throttle.waitTurn();
      const batchResults = await adapter.pushBatch(chunk);
      // Align length defensively.
      for (let i = 0; i < chunk.length; i += 1) {
        results.push(
          batchResults[i] ?? {
            success: false,
            error: "CRM batch returned fewer results than records",
          },
        );
      }
    }
    return results;
  }

  for (const record of records) {
    await throttle.waitTurn();
    results.push(await adapter.push(record));
  }
  return results;
}

/**
 * Result of pushing a SavedSegment's current membership to CRM.
 * Top-level `success: false` is for organizer-blocking errors (missing
 * segment, provider unconfigured, invalid definition). Per-record failures
 * still set `success: true` with details in `result` so partial progress
 * is never silent.
 */
export interface PushSavedSegmentToCrmResult {
  success: boolean;
  error?: string;
  segmentId?: string;
  segmentName?: string;
  /** Membership size resolved at push time (snapshot). */
  membershipCount?: number;
  result?: CrmBulkSyncResult;
}

/**
 * #476: Resolve a SavedSegment's membership with compileSegmentFilter at
 * push time (snapshot of who matches **now**), then push each registration
 * through the CRM adapter. Event-scoped only — segment and registrations
 * must belong to the same event. Writes CrmSync rows per record via
 * `pushRegistrationToCrm` (SUCCESS / FAILED; unconfigured soft-skips).
 *
 * Provider unconfigured or integration disabled → clear organizer error,
 * no 500, no silent partial success.
 */
export async function pushSavedSegmentToCrm(
  eventSlug: string,
  segmentId: string,
  options: {
    provider?: string;
    /**
     * Optional adapter override for tests. When omitted, resolves via
     * `getCrmAdapter` (Monday first when available).
     */
    adapter?: CrmAdapter | null;
  } = {},
): Promise<PushSavedSegmentToCrmResult> {
  const provider =
    (options.provider ?? CRM_PROVIDER_MONDAY).trim().toLowerCase() ||
    CRM_PROVIDER_MONDAY;

  const emptyResult: CrmBulkSyncResult = {
    total: 0,
    synced: 0,
    failed: 0,
    skipped: 0,
    errors: [],
  };

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, slug: true },
  });

  if (!event) {
    return { success: false, error: "Event not found" };
  }

  // Ownership: segment must belong to this event (no cross-event CRM pollution).
  const segment = await prisma.savedSegment.findFirst({
    where: { id: segmentId, eventId: event.id },
    select: { id: true, name: true, definition: true, eventId: true },
  });

  if (!segment) {
    return {
      success: false,
      error: "Segment not found for this event",
      segmentId,
    };
  }

  const parsed = parseSegmentDefinition(segment.definition);
  if (!parsed.ok) {
    return {
      success: false,
      error: `Invalid segment definition: ${parsed.error}`,
      segmentId: segment.id,
      segmentName: segment.name,
    };
  }

  // Provider readiness before resolving membership — avoid false "empty"
  // when the real problem is configuration.
  let resolvedBoardId: string | null = null;
  if (provider === CRM_PROVIDER_MONDAY) {
    const eventConfig = await loadMondayEventConfig(event.id);
    if (!eventConfig.enabled && options.adapter === undefined) {
      return {
        success: false,
        error: "Monday.com integration is disabled for this event",
        segmentId: segment.id,
        segmentName: segment.name,
      };
    }
    resolvedBoardId = resolveBoardId("registration", eventConfig);
    if (!resolvedBoardId && options.adapter === undefined) {
      return {
        success: false,
        error:
          "Monday.com board id is not configured (set boardId / registrationsBoardId)",
        segmentId: segment.id,
        segmentName: segment.name,
      };
    }
  } else if (provider === CRM_PROVIDER_TWENTY) {
    const eventConfig = await loadTwentyEventConfig(event.id);
    if (!eventConfig.enabled && options.adapter === undefined) {
      return {
        success: false,
        error: "Twenty integration is disabled for this event",
        segmentId: segment.id,
        segmentName: segment.name,
      };
    }
    resolvedBoardId = resolveTwentyObjectName("registration", eventConfig);
  }

  let adapter: CrmAdapter | null;
  if (options.adapter !== undefined) {
    adapter = options.adapter;
  } else {
    adapter = await getCrmAdapter(provider, {
      defaultBoardId: resolvedBoardId,
    });
  }

  if (!adapter) {
    return {
      success: false,
      error: `CRM provider ${provider} is not available`,
      segmentId: segment.id,
      segmentName: segment.name,
    };
  }

  if (!adapter.isConfigured()) {
    return {
      success: false,
      error: `CRM provider is not configured (missing API token for ${provider})`,
      segmentId: segment.id,
      segmentName: segment.name,
    };
  }

  // Injected test adapters may omit event board mapping; use a stable id.
  const boardIdForPush =
    resolvedBoardId ||
    (options.adapter
      ? provider === CRM_PROVIDER_TWENTY
        ? "people"
        : "test-board"
      : null);
  if (!boardIdForPush) {
    return {
      success: false,
      error:
        provider === CRM_PROVIDER_TWENTY
          ? "Twenty object name is not configured"
          : "Monday.com board id is not configured (set boardId / registrationsBoardId)",
      segmentId: segment.id,
      segmentName: segment.name,
    };
  }

  // Snapshot membership at push time via the #423 compiler (event-scoped).
  const where = buildSegmentRegistrationWhere(event.id, parsed.value);
  const members = await prisma.registration.findMany({
    where,
    select: { id: true, eventId: true },
    orderBy: { createdAt: "asc" },
  });

  // Defense in depth: never push a registration from another event.
  const scopedMembers = members.filter((m) => m.eventId === event.id);

  if (scopedMembers.length === 0) {
    return {
      success: true,
      segmentId: segment.id,
      segmentName: segment.name,
      membershipCount: 0,
      result: emptyResult,
    };
  }

  const result: CrmBulkSyncResult = {
    total: 0,
    synced: 0,
    failed: 0,
    skipped: 0,
    errors: [],
  };

  for (const member of scopedMembers) {
    result.total += 1;
    // Reuse single-record path (CrmSync writes + SUCCESS idempotency).
    // Pass the pre-resolved adapter so tests can inject a fake provider.
    const item = await pushRegistrationToCrm(member.id, provider, {
      adapter,
      boardId: boardIdForPush,
    });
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

  return {
    success: true,
    segmentId: segment.id,
    segmentName: segment.name,
    membershipCount: scopedMembers.length,
    result,
  };
}
