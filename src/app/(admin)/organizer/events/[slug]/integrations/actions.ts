"use server";

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from "next/cache";
import { requireEventPermission } from "@/lib/event-permission";
import {
  createMondayAdapter,
  getCrmAdapter,
} from "@/lib/crm/adapter";
import {
  bulkPushEventToCrm,
  type CrmBulkSyncResult,
  type CrmSyncRecordTypeChoice,
} from "@/lib/crm/sync";
import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { withSerializableRetry } from "@/lib/prisma-retry";
import {
  getAllowlistedConfigKeys,
  preserveKnownConfigKeys,
  sanitizeIntegrationConfig,
} from "@/lib/integrations/config-fields";

const log = createLogger("slug-integrations-actions");

export interface SetEventIntegrationEnabledResult {
  success: boolean;
  error?: string;
  enabled?: boolean;
}

export interface SaveEventIntegrationConfigResult {
  success: boolean;
  error?: string;
  config?: Record<string, string>;
  rejectedKeys?: string[];
}

const INTEGRATION_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

function revalidateIntegrations(slug: string) {
  revalidatePath(`/organizer/events/${slug}/integrations`);
}

async function resolveEventForAdmin(eventSlug: string): Promise<
  | { ok: true; eventId: string; slug: string }
  | { ok: false; error: string }
> {
  try {
    await requireEventPermission("event:manage", { eventSlug });
  } catch {
    return { ok: false, error: "Unauthorized" };
  }

  const slug = eventSlug?.trim();
  if (!slug) {
    return { ok: false, error: "Event not found" };
  }

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
  if (!event) {
    return { ok: false, error: "Event not found" };
  }

  return { ok: true, eventId: event.id, slug: event.slug };
}

function normalizeIntegrationId(
  integrationId: string,
): { ok: true; id: string } | { ok: false; error: string } {
  const id = integrationId?.trim().toLowerCase();
  if (!id || !INTEGRATION_ID_PATTERN.test(id)) {
    return { ok: false, error: "Invalid integration" };
  }
  return { ok: true, id };
}

/**
 * Upsert EventIntegration.enabled for (eventId, integrationId).
 * Scoped to the event resolved from slug — never accepts a free-form eventId.
 */
export async function setEventIntegrationEnabledAction(
  eventSlug: string,
  integrationId: string,
  enabled: boolean,
): Promise<SetEventIntegrationEnabledResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }
    const resolved = await resolveEventForAdmin(eventSlug);
    if (!resolved.ok) {
      return { success: false, error: resolved.error };
    }

    const idResult = normalizeIntegrationId(integrationId);
    if (!idResult.ok) {
      return { success: false, error: idResult.error };
    }

    const nextEnabled = Boolean(enabled);

    const row = await prisma.eventIntegration.upsert({
      where: {
        eventId_integrationId: {
          eventId: resolved.eventId,
          integrationId: idResult.id,
        },
      },
      create: {
        eventId: resolved.eventId,
        integrationId: idResult.id,
        enabled: nextEnabled,
      },
      update: {
        enabled: nextEnabled,
      },
      select: {
        enabled: true,
        eventId: true,
        integrationId: true,
      },
    });

    // Defense in depth: upsert is keyed on the resolved event id.
    if (row.eventId !== resolved.eventId) {
      return { success: false, error: "Event scope mismatch" };
    }

    revalidateIntegrations(resolved.slug);
    return { success: true, enabled: row.enabled };
  } catch (error) {
    log.error("Failed to update integration enabled state:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to update integration",
    };
  }
}

/**
 * Save NON-SECRET EventIntegration.config fields only.
 * Secret-looking and non-allowlisted keys are stripped server-side.
 * Never accepts or stores API keys / tokens.
 */
export async function saveEventIntegrationConfigAction(
  eventSlug: string,
  integrationId: string,
  rawConfig: Record<string, unknown>,
): Promise<SaveEventIntegrationConfigResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }
    const resolved = await resolveEventForAdmin(eventSlug);
    if (!resolved.ok) {
      return { success: false, error: resolved.error };
    }

    const idResult = normalizeIntegrationId(integrationId);
    if (!idResult.ok) {
      return { success: false, error: idResult.error };
    }

    // Never log rawConfig — clients may smuggle secret field names.
    const { config: sanitizedConfig, rejectedKeys } = sanitizeIntegrationConfig(
      idResult.id,
      rawConfig,
    );

    // Preserve any EXISTING config keys this codebase explicitly knows
    // are legitimate for this integration id (its own scalar allowlist,
    // plus anything registered as a cross-feature "foreign" key in
    // KNOWN_FOREIGN_CONFIG_KEYS — e.g. Beehiiv's `fieldMappings`, written
    // by a different feature/action against the SAME EventIntegration
    // row). Before this fix, `update: { config }` replaced the whole
    // JSON column wholesale, so saving this generic form for an
    // integration that ALSO has foreign structured data would silently
    // wipe it. Excludes THIS integration id's own allowlist from what's
    // preserved (`sanitizedConfig` below fully replaces/clears those
    // fields, matching this action's existing intended semantics for its
    // own concern) — anything not explicitly recognized by either known
    // source is always dropped, a positive allowlist rather than a
    // "doesn't look secret" guess (round 5: an earlier blocklist-shaped
    // version of this fix missed several secret-name variants and any
    // nested-object bypass entirely).
    // The read + merge + write happens inside one SERIALIZABLE transaction
    // (retried on conflict) so a concurrent save from the OTHER action
    // touching this same column can't silently lose either write.
    const ownAllowlist = getAllowlistedConfigKeys(idResult.id);
    const row = await withSerializableRetry(async (tx) => {
      const existing = await tx.eventIntegration.findUnique({
        where: {
          eventId_integrationId: {
            eventId: resolved.eventId,
            integrationId: idResult.id,
          },
        },
        select: { config: true },
      });
      const preserved = preserveKnownConfigKeys(
        existing?.config,
        idResult.id,
        ownAllowlist,
      );
      const config = {
        ...preserved,
        ...sanitizedConfig,
      } as unknown as Prisma.InputJsonValue;

      return tx.eventIntegration.upsert({
        where: {
          eventId_integrationId: {
            eventId: resolved.eventId,
            integrationId: idResult.id,
          },
        },
        create: {
          eventId: resolved.eventId,
          integrationId: idResult.id,
          enabled: false,
          config,
        },
        update: {
          config,
        },
        select: {
          eventId: true,
        },
      });
    });

    if (row.eventId !== resolved.eventId) {
      return { success: false, error: "Event scope mismatch" };
    }

    revalidateIntegrations(resolved.slug);

    // Return exactly this save's own sanitized fields — never re-derive
    // from the merged row, which also carries foreign keys another
    // feature owns (#80 code review: a naive re-parse of the merged
    // column could re-expose a secret-looking value that predated this
    // sanitizer, even though it was correctly excluded from what got
    // preserved/written).
    return {
      success: true,
      config: sanitizedConfig,
      rejectedKeys,
    };
  } catch (error) {
    log.error("Failed to save integration config:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to save configuration",
    };
  }
}

export interface TestMondayConnectionResult {
  success: boolean;
  error?: string;
  detail?: string;
}

/**
 * Probe Monday.com with MONDAY_API_TOKEN (me query). Never accepts or returns
 * the token. Safe when unset — returns a clear not-configured result.
 */
export async function testMondayConnectionAction(
  eventSlug: string,
): Promise<TestMondayConnectionResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }
    const resolved = await resolveEventForAdmin(eventSlug);
    if (!resolved.ok) {
      return { success: false, error: resolved.error };
    }

    const adapter = createMondayAdapter();
    const result = await adapter.testConnection();
    if (!result.ok) {
      return { success: false, error: result.error };
    }
    return { success: true, detail: result.detail };
  } catch (error) {
    log.error("Monday.com connection test failed:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Monday.com connection test failed",
    };
  }
}

export interface PushEventToCrmActionResult {
  success: boolean;
  error?: string;
  result?: CrmBulkSyncResult;
}

/**
 * Organizer-triggered CRM push for registrations and/or sponsors.
 * Writes CrmSync rows; idempotent on successful (recordId, provider) pairs.
 * Provider defaults to Monday.com. Token never accepted from the client.
 */
export async function pushEventToCrmAction(
  eventSlug: string,
  options: {
    recordTypes: CrmSyncRecordTypeChoice[];
    provider?: string;
  },
): Promise<PushEventToCrmActionResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }
    const resolved = await resolveEventForAdmin(eventSlug);
    if (!resolved.ok) {
      return { success: false, error: resolved.error };
    }

    const provider = (options.provider ?? "monday").trim().toLowerCase() || "monday";
    const adapter = await getCrmAdapter(provider);
    if (!adapter) {
      return {
        success: false,
        error: `CRM provider ${provider} is not available`,
      };
    }
    if (!adapter.isConfigured()) {
      return {
        success: false,
        error: `${provider} is not configured (API token missing in environment)`,
      };
    }

    const result = await bulkPushEventToCrm(resolved.slug, {
      recordTypes: options.recordTypes,
      provider,
    });

    revalidateIntegrations(resolved.slug);
    return { success: true, result };
  } catch (error) {
    log.error("CRM bulk push failed:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "CRM bulk push failed",
    };
  }
}
