"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from "@/lib/db";
import { EspProvider, Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { bulkSyncEvent } from "@/lib/esp/sync";
import { requireAdmin } from "@/lib/auth";
import { withSerializableRetry } from "@/lib/prisma-retry";
import {
  parseEspConfigFormData,
  testBeehiivConnection,
  validateEspConfigInput,
  type BeehiivConnectionResult,
} from "@/lib/esp/beehiiv-connection";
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
 * Persist non-secret ESP settings on Event (espProvider / espListId / espEnabled).
 * Never accepts, stores, or logs API keys — keys remain env-gated only.
 */
export async function updateEspConfigAction(
  formData: FormData,
  eventSlug: string,
): Promise<UpdateEspConfigResult> {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    const parsed = parseEspConfigFormData(formData);
    // rejectedSecretFields is intentionally unused beyond parse — secrets are dropped.

    const validation = validateEspConfigInput(parsed);
    if (!validation.ok) {
      return { success: false, error: validation.error };
    }

    const { espEnabled, espProvider, espListId } = parsed;

    await prisma.event.update({
      where: { slug: eventSlug },
      data: {
        espEnabled,
        espProvider: espEnabled
          ? (espProvider as EspProvider)
          : null,
        espListId: espEnabled ? espListId : null,
      },
    });

    return { success: true };
  } catch (error) {
    // Never log form payloads — they might include smuggled secret fields.
    console.error(
      "Failed to update ESP configuration:",
      error instanceof Error ? error.message : "unknown error",
    );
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
    const adminId = await requireAdmin().catch(() => null);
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
        select: { espListId: true },
      });
      listId = event?.espListId ?? null;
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
    console.error(
      "Beehiiv connection test failed:",
      error instanceof Error ? error.message : "unknown error",
    );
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
    const adminId = await requireAdmin().catch(() => null);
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
    console.error(
      "Bulk sync failed:",
      error instanceof Error ? error.message : "unknown error",
    );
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
    const adminId = await requireAdmin().catch(() => null);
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

    // Gated off pending Mark's consent decision — see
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
    console.error(
      "Failed to load Beehiiv field mapping config:",
      error instanceof Error ? error.message : "unknown error",
    );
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
    const adminId = await requireAdmin().catch(() => null);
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
    // Gated off pending Mark's consent decision — see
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
    console.error(
      "Failed to save Beehiiv field mappings:",
      error instanceof Error ? error.message : "unknown error",
    );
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
    const adminId = await requireAdmin().catch(() => null);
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
    const target = resolveBeehiivSubscribeTarget(event);

    const storedRouting = reconstructSignupRoutingConfig(
      (integration?.config as Record<string, unknown> | null)
        ?.signupRouting,
    );
    const selectedFlowId = storedRouting?.newsletterBoxSignupFlowId ?? null;

    if (!target) {
      return {
        success: true,
        connected: false,
        signupFlows: [],
        selectedFlowId,
      };
    }

    try {
      const provider = new BeehiivProvider({
        publicationId: target.publicationId,
      });
      const signupFlows = await provider.listSignupFlows();
      return { success: true, connected: true, signupFlows, selectedFlowId };
    } catch (error) {
      return {
        success: true,
        connected: true,
        signupFlows: [],
        selectedFlowId,
        flowsError:
          error instanceof Error
            ? error.message
            : "Failed to load Beehiiv signup flows",
      };
    }
  } catch (error) {
    console.error(
      "Failed to load Beehiiv signup routing config:",
      error instanceof Error ? error.message : "unknown error",
    );
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load signup routing configuration",
    };
  }
}

interface SaveBeehiivSignupRoutingResult {
  success: boolean;
  selectedFlowId?: string | null;
  error?: string;
}

/**
 * Save (or clear, when `signupFlowId` is null) which Beehiiv signup flow
 * the public newsletter box redirects a subscriber to after a successful
 * `/api/subscribe` for this event (#79). Re-validates the chosen id
 * against a FRESH fetch of the event's live signup flows — mirrors
 * `saveBeehiivFieldMappingsAction`'s "validate against the event's CURRENT
 * catalog" discipline, so a stale/removed flow id can never be saved.
 */
export async function saveBeehiivSignupRoutingAction(
  eventSlug: string,
  signupFlowId: string | null,
): Promise<SaveBeehiivSignupRoutingResult> {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    if (signupFlowId !== null && typeof signupFlowId !== "string") {
      return { success: false, error: "Invalid signup flow selection" };
    }
    const trimmedFlowId = signupFlowId?.trim() || null;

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

    if (trimmedFlowId) {
      const { resolveBeehiivSubscribeTarget } = await import(
        "@/lib/esp/newsletter-subscribe"
      );
      const target = resolveBeehiivSubscribeTarget(event);
      if (!target) {
        return {
          success: false,
          error:
            "Beehiiv is not connected for this event — enable ESP with Beehiiv and a publication ID first.",
        };
      }

      const provider = new BeehiivProvider({
        publicationId: target.publicationId,
      });
      const liveFlows = await provider.listSignupFlows();
      if (!liveFlows.some((flow) => flow.id === trimmedFlowId)) {
        return {
          success: false,
          error:
            "That signup flow no longer exists in Beehiiv. Refresh and pick another.",
        };
      }
    }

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
      const preserved = preserveKnownConfigKeys(
        existing?.config,
        SIGNUP_ROUTING_INTEGRATION_ID,
        SIGNUP_ROUTING_OWN_KEYS,
      );
      const nextConfig: Record<string, unknown> = { ...preserved };
      if (trimmedFlowId) {
        nextConfig.signupRouting = {
          newsletterBoxSignupFlowId: trimmedFlowId,
        };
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

    return { success: true, selectedFlowId: trimmedFlowId };
  } catch (error) {
    console.error(
      "Failed to save Beehiiv signup routing:",
      error instanceof Error ? error.message : "unknown error",
    );
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to save signup routing configuration",
    };
  }
}
