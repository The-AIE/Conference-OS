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

export async function updateEspConfigAction(
  formData: FormData,
  eventSlug: string
): Promise<UpdateEspConfigResult> {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    const espEnabled = formData.get("espEnabled") === "on";
    const espProvider = formData.get("espProvider") as string | null;
    const espListId = formData.get("espListId") as string | null;

    // Validate input
    if (espEnabled && !espProvider) {
      return {
        success: false,
        error: "Provider is required when ESP is enabled",
      };
    }

    if (espEnabled && !espListId) {
      return {
        success: false,
        error: "List ID is required when ESP is enabled",
      };
    }

    // Update event configuration
    await prisma.event.update({
      where: { slug: eventSlug },
      data: {
        espEnabled,
        espProvider: espEnabled ? (espProvider as EspProvider) : null,
        espListId: espEnabled ? espListId : null,
      },
    });

    return { success: true };
  } catch (error) {
    console.error("Failed to update ESP configuration:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to update configuration",
    };
  }
}

export async function bulkSyncAction(
  eventSlug: string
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
    console.error("Bulk sync failed:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Bulk sync failed",
    };
  }
}
