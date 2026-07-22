"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from "@/lib/db";
import { EspProvider } from "@prisma/client";
import { bulkSyncEvent } from "@/lib/esp/sync";
import { requireAdmin } from "@/lib/auth";
import {
  parseEspConfigFormData,
  testBeehiivConnection,
  validateEspConfigInput,
  type BeehiivConnectionResult,
} from "@/lib/esp/beehiiv-connection";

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
