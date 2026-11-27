"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { bulkSyncEvent } from "@/lib/esp/sync";
import { requireEventPermission } from "@/lib/event-permission";
import { withSerializableRetry } from "@/lib/prisma-retry";
import {
  testBeehiivConnection,
  type BeehiivConnectionResult,
} from "@/lib/esp/beehiiv-connection";
import { resolveEspBinding } from "@/lib/site-integration-settings";
import {
  buildSourceFieldCatalog,
  CUSTOM_QUESTION_MAPPING_ENABLED,
  parseStoredFieldMappings,
  validateFieldMappingInput,
  type FieldMappingRule,
  type SourceFieldDescriptor,
} from "@/lib/esp/field-mapping";
import { preserveKnownConfigKeys } from "@/lib/integrations/config-fields";
import { BeehiivProvider } from "@/lib/esp/providers/beehiiv";
import type {
  BeehiivSignupFlowSummary,
} from "@/lib/esp/providers/beehiiv";
import { reconstructSignupRoutingConfig } from "@/lib/esp/signup-routing";
import { saveBeehiivCfpSubmissionTagsAction as saveBeehiivCfpSubmissionTagsImpl } from "./actions/cfp-submission-tags";

const log = createLogger("slug-esp-actions");

/** Only Beehiiv has a configurable field-mapping engine today (#80). */
const FIELD_MAPPING_INTEGRATION_ID = "beehiiv";

/** This action's own EventIntegration.config key, excluded from what it preserves from elsewhere (it writes this one itself). */
const FIELD_MAPPING_OWN_KEYS: ReadonlySet<string> = new Set(["fieldMappings"]);

/** Only Beehiiv has signup flows / subscribe forms (#79). Same integration row as field-mapping. */
const SIGNUP_ROUTING_INTEGRATION_ID = "beehiiv";

/** This action's own EventIntegration.config key, excluded from what it preserves from elsewhere. */
const SIGNUP_ROUTING_OWN_KEYS: ReadonlySet<string> = new Set(["signupRouting"]);

interface UpdateEspConfigResult {
  success: boolean;
  error?: string;
}

interface BulkSyncResult {
  success: boolean;
  synced?: number;
  total?: number;
  error?: string;
}

export type TestBeehiivConnectionActionResult = BeehiivConnectionResult & {
  success: boolean;
  error?: string;
};

/**
 * @deprecated (#658) Provider binding moved to SiteIntegrationSettings.
 * Event-level writes are rejected — use Site Admin → ESP
 * (`updateSiteEspConfigAction`). Kept so stale clients get a clear error
 * instead of silently writing deprecated Event columns.
 */
export async function updateEspConfigAction(
  _formData: FormData,
  _eventSlug: string,
): Promise<UpdateEspConfigResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug: _eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    return {
      success: false,
      error:
        "ESP provider and list ID are managed deployment-wide under Site Admin → ESP. This event page is read-only for the binding.",
    };
  } catch (error) {
    log.error("Failed to update ESP configuration:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to update configuration",
    };
  }
}

/**
 * Validate the Beehiiv connection using the deployment env API key only.
 * Returns connected / not_configured / error — never the key value.
 */
export async function testBeehiivConnectionAction(
  eventSlug: string,
  publicationId?: string | null,
): Promise<TestBeehiivConnectionActionResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return {
        success: false,
        status: "error",
        message: "Unauthorized",
        error: "Unauthorized",
      };
    }

    let listId = publicationId?.trim() || null;

    if (!listId) {
      const event = await prisma.event.findUnique({
        where: { slug: eventSlug },
        select: {
          espListId: true,
          espEnabled: true,
          espProvider: true,
        },
      });
      const binding = await resolveEspBinding({
        eventFallback: event
          ? {
              espEnabled: event.espEnabled,
              espProvider: event.espProvider,
              espListId: event.espListId,
            }
          : null,
      });
      listId = binding.espListId ?? null;
    }

    const result = await testBeehiivConnection({
      publicationId: listId,
    });

    return {
      success: result.status === "connected",
      status: result.status,
      message: result.message,
      ...(result.status !== "connected"
        ? { error: result.message }
        : {}),
    };
  } catch (error) {
    log.error("Beehiiv connection test failed:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      status: "error",
      message:
        error instanceof Error
          ? error.message
          : "Beehiiv connection test failed",
      error:
        error instanceof Error
          ? error.message
          : "Beehiiv connection test failed",
    };
  }
}

export async function bulkSyncAction(
  eventSlug: string,
): Promise<BulkSyncResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    const result = await bulkSyncEvent(eventSlug);

    if (result.total === 0 && result.errors.length > 0) {
      return {
        success: false,
        error: result.errors[0].error,
      };
    }

    return {
      success: true,
      synced: result.synced,
      total: result.total,
    };
  } catch (error) {
    log.error("Bulk sync failed:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error: error instanceof Error ? error.message : "Bulk sync failed",
    };
  }
}

interface GetBeehiivFieldMappingConfigResult {
  success: boolean;
  mappings?: FieldMappingRule[];
  sourceFields?: SourceFieldDescriptor[];
  error?: string;
}

/**
 * Read the event's source-field catalog (static fields + its own active
 * custom registration questions) and its currently-saved Beehiiv field
 * mappings (#80). Malformed/stale stored rules are dropped defensively,
 * never thrown — see `parseStoredFieldMappings`.
 */
export async function getBeehiivFieldMappingConfigAction(
  eventSlug: string,
): Promise<GetBeehiivFieldMappingConfigResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true },
    });
    if (!event) {
      return { success: false, error: "Event not found" };
    }

    const [questions, integration] = await Promise.all([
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
      integration?.config as Record<string, unknown> | null
    )?.fieldMappings;
    const mappings = parseStoredFieldMappings(rawMappings, allowedSourceKeys);

    return { success: true, mappings, sourceFields };
  } catch (error) {
    log.error("Failed to load Beehiiv field mapping config:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load field mapping configuration",
    };
  }
}

interface SaveBeehiivFieldMappingsResult {
  success: boolean;
  mappings?: FieldMappingRule[];
  error?: string;
}

/**
 * Save the event's Beehiiv field mappings (#80). Validates against the
 * event's CURRENT source-field catalog (its active custom questions may
 * have changed since the editor loaded) and rejects the whole save with a
 * specific error on any invalid row, rather than silently dropping rows.
 */
export async function saveBeehiivFieldMappingsAction(
  eventSlug: string,
  rawMappings: unknown,
): Promise<SaveBeehiivFieldMappingsResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true },
    });
    if (!event) {
      return { success: false, error: "Event not found" };
    }

    const questions = await prisma.registrationQuestion.findMany({
      where: { eventId: event.id, active: true },
      select: { id: true, label: true },
    });
    // Permanently disabled (issue #989) — see
    // CUSTOM_QUESTION_MAPPING_ENABLED's doc comment in field-mapping.ts.
    const sourceFields = buildSourceFieldCatalog(
      CUSTOM_QUESTION_MAPPING_ENABLED ? questions : [],
    );
    const allowedSourceKeys = new Set(sourceFields.map((f) => f.key));

    const validation = validateFieldMappingInput(rawMappings, allowedSourceKeys);
    if (!validation.ok) {
      return { success: false, error: validation.error };
    }

    // Read + merge + write inside one SERIALIZABLE transaction (retried
    // on conflict) — this and the generic per-event integration config
    // save (integrations/actions.ts) both read-modify-write the SAME
    // EventIntegration.config column; without this, a concurrent save
    // from either action could silently discard the other's newer data
    // (#80 code review, "lost update" finding).
    await withSerializableRetry(async (tx) => {
      const existing = await tx.eventIntegration.findUnique({
        where: {
          eventId_integrationId: {
            eventId: event.id,
            integrationId: FIELD_MAPPING_INTEGRATION_ID,
          },
        },
        select: { config: true },
      });
      // This action owns only `fieldMappings` on this row — everything
      // else (e.g. Beehiiv's OWN generic `notes` field, owned by the
      // OTHER action in integrations/actions.ts) is preserved via the
      // SAME positive-allowlist logic that action uses, keyed off what
      // this codebase explicitly knows is legitimate for "beehiiv"
      // (#80 code review rounds 3 and 5: an earlier version of this fix
      // spread `existingConfig` wholesale, then a blocklist-shaped
      // version still missed several secret-name variants and any
      // nested-object bypass entirely).
      const preserved = preserveKnownConfigKeys(
        existing?.config,
        FIELD_MAPPING_INTEGRATION_ID,
        FIELD_MAPPING_OWN_KEYS,
      );
      const nextConfig = {
        ...preserved,
        fieldMappings: validation.mappings,
      } as unknown as Prisma.InputJsonValue;

      return tx.eventIntegration.upsert({
        where: {
          eventId_integrationId: {
            eventId: event.id,
            integrationId: FIELD_MAPPING_INTEGRATION_ID,
          },
        },
        create: {
          eventId: event.id,
          integrationId: FIELD_MAPPING_INTEGRATION_ID,
          enabled: false,
          config: nextConfig,
        },
        update: {
          config: nextConfig,
        },
      });
    });

    revalidatePath(`/organizer/events/${eventSlug}/esp`);

    return { success: true, mappings: validation.mappings };
  } catch (error) {
    log.error("Failed to save Beehiiv field mappings:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to save field mapping configuration",
    };
  }
}

interface GetBeehiivSignupRoutingConfigResult {
  success: boolean;
  /** False when this event has no resolvable Beehiiv target (not enabled, wrong provider, or no publication configured) — not an error, just nothing to route. */
  connected?: boolean;
  signupFlows?: BeehiivSignupFlowSummary[];
  /**
   * Currently-saved flow id (may reference a flow no longer present in
   * `signupFlows` if it was renamed/deleted in Beehiiv since — the editor
   * shows it as an unresolved selection rather than silently dropping it).
   */
  selectedFlowId?: string | null;
  /** Registration → ESP sync signup-flow id (#79 registration entry point). */
  selectedRegistrationFlowId?: string | null;
  /** Best-effort: set when the flow list itself couldn't be fetched (network/API error), while the save UI still renders. */
  flowsError?: string;
  error?: string;
}

/**
 * Read the event's resolvable Beehiiv publication (same target the public
 * newsletter box actually pushes to — `resolveBeehiivSubscribeTarget`),
 * its live signup flows, and the currently-saved routing choice (#79).
 */
export async function getBeehiivSignupRoutingConfigAction(
  eventSlug: string,
): Promise<GetBeehiivSignupRoutingConfigResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: {
        id: true,
        slug: true,
        espEnabled: true,
        espProvider: true,
        espListId: true,
      },
    });
    if (!event) {
      return { success: false, error: "Event not found" };
    }

    const binding = await resolveEspBinding({
      eventFallback: {
        espEnabled: event.espEnabled,
        espProvider: event.espProvider,
        espListId: event.espListId,
      },
    });

    const integration = await prisma.eventIntegration.findUnique({
      where: {
        eventId_integrationId: {
          eventId: event.id,
          integrationId: SIGNUP_ROUTING_INTEGRATION_ID,
        },
      },
      select: { config: true },
    });

    const { resolveBeehiivSubscribeTarget } = await import(
      "@/lib/esp/newsletter-subscribe"
    );
    const target = resolveBeehiivSubscribeTarget({
      slug: event.slug,
      ...binding,
    });

    const storedRouting = reconstructSignupRoutingConfig(
      (integration?.config as Record<string, unknown> | null)
        ?.signupRouting,
    );
    const selectedFlowId = storedRouting?.newsletterBoxSignupFlowId ?? null;
    const selectedRegistrationFlowId =
      storedRouting?.registrationSignupFlowId ?? null;

    if (!target) {
      return {
        success: true,
        connected: false,
        signupFlows: [],
        selectedFlowId,
        selectedRegistrationFlowId,
      };
    }

    try {
      const provider = new BeehiivProvider({
        publicationId: target.publicationId,
      });
      const signupFlows = await provider.listSignupFlows();
      return {
        success: true,
        connected: true,
        signupFlows,
        selectedFlowId,
        selectedRegistrationFlowId,
      };
    } catch (error) {
      return {
        success: true,
        connected: true,
        signupFlows: [],
        selectedFlowId,
        selectedRegistrationFlowId,
        flowsError:
          error instanceof Error
            ? error.message
            : "Failed to load Beehiiv signup flows",
      };
    }
  } catch (error) {
    log.error("Failed to load Beehiiv signup routing config:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load signup routing configuration",
    };
  }
}

export type SaveBeehiivSignupRoutingInput = {
  newsletterBoxSignupFlowId?: string | null;
  registrationSignupFlowId?: string | null;
};

interface SaveBeehiivSignupRoutingResult {
  success: boolean;
  selectedFlowId?: string | null;
  selectedRegistrationFlowId?: string | null;
  error?: string;
}

/**
 * Save Beehiiv signup-flow routing for newsletter box and/or registration
 * (#79). Either field may be null to clear. Re-validates any non-null id
 * against a FRESH fetch of live signup flows so a stale/removed flow can
 * never be saved. Clearing always works even when Beehiiv is disconnected.
 *
 * Backward-compat: a bare `string | null` second argument is treated as
 * newsletter-box only (preserves any existing registration flow id).
 */
export async function saveBeehiivSignupRoutingAction(
  eventSlug: string,
  input: string | null | SaveBeehiivSignupRoutingInput,
): Promise<SaveBeehiivSignupRoutingResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: {
        id: true,
        slug: true,
        espEnabled: true,
        espProvider: true,
        espListId: true,
      },
    });
    if (!event) {
      return { success: false, error: "Event not found" };
    }

    const binding = await resolveEspBinding({
      eventFallback: {
        espEnabled: event.espEnabled,
        espProvider: event.espProvider,
        espListId: event.espListId,
      },
    });

    // Determine what the caller actually wants to change. Fields the caller
    // OMITS must be preserved from a FRESH read taken INSIDE the atomic
    // transaction below, never from a pre-transaction snapshot — otherwise
    // two concurrent partial saves (one touching only the newsletter field,
    // one touching only the registration field) can each read a stale copy
    // of the field they're not changing and clobber the other's newer write
    // on commit. This is exactly the "lost update" class `withSerializableRetry`
    // exists to prevent (see its docstring, #80 code review) — but only if
    // the merge-worthy read happens inside `fn`, where a retry re-runs it.
    let newsletterSupplied = false;
    let newsletterValue: string | null = null;
    let registrationSupplied = false;
    let registrationValue: string | null = null;

    if (input === null || typeof input === "string") {
      if (input !== null && typeof input !== "string") {
        return { success: false, error: "Invalid signup flow selection" };
      }
      newsletterSupplied = true;
      newsletterValue = typeof input === "string" ? input.trim() || null : null;
      // Legacy single-arg form never touches registration.
    } else if (input && typeof input === "object" && !Array.isArray(input)) {
      if ("newsletterBoxSignupFlowId" in input) {
        const v = input.newsletterBoxSignupFlowId;
        if (v !== null && v !== undefined && typeof v !== "string") {
          return { success: false, error: "Invalid newsletter signup flow selection" };
        }
        newsletterSupplied = true;
        newsletterValue = typeof v === "string" ? v.trim() || null : null;
      }
      if ("registrationSignupFlowId" in input) {
        const v = input.registrationSignupFlowId;
        if (v !== null && v !== undefined && typeof v !== "string") {
          return {
            success: false,
            error: "Invalid registration signup flow selection",
          };
        }
        registrationSupplied = true;
        registrationValue = typeof v === "string" ? v.trim() || null : null;
      }
    } else {
      return { success: false, error: "Invalid signup flow selection" };
    }

    const idsToValidate = [
      newsletterSupplied ? newsletterValue : null,
      registrationSupplied ? registrationValue : null,
    ].filter((id): id is string => Boolean(id));

    if (idsToValidate.length > 0) {
      const { resolveBeehiivSubscribeTarget } = await import(
        "@/lib/esp/newsletter-subscribe"
      );
      const target = resolveBeehiivSubscribeTarget({
        slug: event.slug,
        ...binding,
      });
      if (!target) {
        return {
          success: false,
          error:
            "Beehiiv is not connected — enable ESP with Beehiiv and a publication ID under Site Admin → ESP first.",
        };
      }

      const provider = new BeehiivProvider({
        publicationId: target.publicationId,
      });
      const liveFlows = await provider.listSignupFlows();
      const liveIds = new Set(liveFlows.map((f) => f.id));
      for (const id of idsToValidate) {
        if (!liveIds.has(id)) {
          return {
            success: false,
            error:
              "That signup flow no longer exists in Beehiiv. Refresh and pick another.",
          };
        }
      }
    }

    let finalNewsletterBoxSignupFlowId: string | null = null;
    let finalRegistrationSignupFlowId: string | null = null;

    await withSerializableRetry(async (tx) => {
      const existing = await tx.eventIntegration.findUnique({
        where: {
          eventId_integrationId: {
            eventId: event.id,
            integrationId: SIGNUP_ROUTING_INTEGRATION_ID,
          },
        },
        select: { config: true },
      });

      // Re-derive the omitted field from THIS attempt's fresh read, not any
      // snapshot taken before the transaction started.
      const existingRouting = reconstructSignupRoutingConfig(
        (existing?.config as Record<string, unknown> | null)?.signupRouting,
      );
      finalNewsletterBoxSignupFlowId = newsletterSupplied
        ? newsletterValue
        : (existingRouting?.newsletterBoxSignupFlowId ?? null);
      finalRegistrationSignupFlowId = registrationSupplied
        ? registrationValue
        : (existingRouting?.registrationSignupFlowId ?? null);

      const preserved = preserveKnownConfigKeys(
        existing?.config,
        SIGNUP_ROUTING_INTEGRATION_ID,
        SIGNUP_ROUTING_OWN_KEYS,
      );
      const nextConfig: Record<string, unknown> = { ...preserved };
      const routing: Record<string, string> = {};
      if (finalNewsletterBoxSignupFlowId) {
        routing.newsletterBoxSignupFlowId = finalNewsletterBoxSignupFlowId;
      }
      if (finalRegistrationSignupFlowId) {
        routing.registrationSignupFlowId = finalRegistrationSignupFlowId;
      }
      if (Object.keys(routing).length > 0) {
        nextConfig.signupRouting = routing;
      } else {
        delete nextConfig.signupRouting;
      }

      return tx.eventIntegration.upsert({
        where: {
          eventId_integrationId: {
            eventId: event.id,
            integrationId: SIGNUP_ROUTING_INTEGRATION_ID,
          },
        },
        create: {
          eventId: event.id,
          integrationId: SIGNUP_ROUTING_INTEGRATION_ID,
          enabled: false,
          config: nextConfig as unknown as Prisma.InputJsonValue,
        },
        update: {
          config: nextConfig as unknown as Prisma.InputJsonValue,
        },
      });
    });

    revalidatePath(`/organizer/events/${eventSlug}/esp`);

    return {
      success: true,
      selectedFlowId: finalNewsletterBoxSignupFlowId,
      selectedRegistrationFlowId: finalRegistrationSignupFlowId,
    };
  } catch (error) {
    log.error("Failed to save Beehiiv signup routing:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to save signup routing configuration",
    };
  }
}

// #2309. The implementation lives in ./actions/cfp-submission-tags so this file
// stays under the 800-line actions budget. "use server" files may not
// re-export, so this is a local async wrapper.
export async function saveBeehiivCfpSubmissionTagsAction(
  eventSlug: string,
  tagsText: string,
): Promise<Awaited<ReturnType<typeof saveBeehiivCfpSubmissionTagsImpl>>> {
  const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
  if (!adminId) {
    return { success: false, error: "Unauthorized" };
  }
  return saveBeehiivCfpSubmissionTagsImpl(eventSlug, tagsText);
}
