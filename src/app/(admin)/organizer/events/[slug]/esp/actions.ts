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

/** Only Beehiiv has a configurable field-mapping engine today (#80). */
const FIELD_MAPPING_INTEGRATION_ID = "beehiiv";

/** This action's own EventIntegration.config key, excluded from what it preserves from elsewhere (it writes this one itself). */
const FIELD_MAPPING_OWN_KEYS: ReadonlySet<string> = new Set(["fieldMappings"]);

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
