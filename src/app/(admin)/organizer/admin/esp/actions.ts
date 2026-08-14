/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
"use server";

import { createLogger } from "@/lib/logger";
import { revalidatePath } from "next/cache";
import type { EspProvider } from "@prisma/client";
import { requireAdmin } from "@/lib/auth";
import {
  parseEspConfigFormData,
  testBeehiivConnection,
  validateEspConfigInput,
  type BeehiivConnectionResult,
} from "@/lib/esp/beehiiv-connection";
import {
  seedSiteSettingsFromFingerprintKey,
  upsertSiteIntegrationSettings,
  type SiteIntegrationSettingsView,
} from "@/lib/site-integration-settings";

const log = createLogger("admin-esp-actions");

interface UpdateSiteEspResult {
  success: boolean;
  error?: string;
  settings?: SiteIntegrationSettingsView;
}

/**
 * Persist deployment-wide ESP binding + optional webinar API key on
 * SiteIntegrationSettings (#658). Site-admin only. Never logs secret fields.
 */
export async function updateSiteEspConfigAction(
  formData: FormData,
): Promise<UpdateSiteEspResult> {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    const parsed = parseEspConfigFormData(formData);
    const validation = validateEspConfigInput(parsed);
    if (!validation.ok) {
      return { success: false, error: validation.error };
    }

    // Optional webinar key: only update when the form includes the field
    // with a non-empty value, or an explicit clear flag.
    const clearWebinar =
      formData.get("clearWebinarApiKey") === "on" ||
      formData.get("clearWebinarApiKey") === "true";
    const webinarRaw = formData.get("webinarApiKey");
    let webinarApiKey: string | null | undefined = undefined;
    if (clearWebinar) {
      webinarApiKey = null;
    } else if (typeof webinarRaw === "string" && webinarRaw.trim()) {
      webinarApiKey = webinarRaw.trim();
    }

    const settings = await upsertSiteIntegrationSettings({
      espEnabled: parsed.espEnabled,
      espProvider: parsed.espEnabled
        ? (parsed.espProvider as EspProvider)
        : null,
      espListId: parsed.espEnabled ? parsed.espListId : null,
      ...(webinarApiKey !== undefined ? { webinarApiKey } : {}),
    });

    revalidatePath("/organizer/admin/esp");
    revalidatePath("/organizer/admin/integrations");

    return { success: true, settings };
  } catch (error) {
    log.error("Failed to update site ESP configuration:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      // Never surface error.message: it can reach Prisma and embed model/
      // column/connection-target detail. Full detail is already logged above.
      error: "Failed to update site ESP configuration",
    };
  }
}

/**
 * When multiple events have different ESP configs, the admin picks one
 * fingerprint to become the deployment default. Seeds SiteIntegrationSettings
 * from that event group (webinar key sealed from DB source, never from client).
 */
export async function resolveEspDivergenceAction(
  fingerprintKey: string,
): Promise<UpdateSiteEspResult> {
  try {
    const adminId = await requireAdmin().catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    if (!fingerprintKey || typeof fingerprintKey !== "string") {
      return { success: false, error: "Invalid configuration selection" };
    }

    const result = await seedSiteSettingsFromFingerprintKey(fingerprintKey);
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    revalidatePath("/organizer/admin/esp");
    revalidatePath("/organizer/admin/integrations");

    return { success: true, settings: result.settings };
  } catch (error) {
    log.error("Failed to resolve ESP config divergence:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      // Never surface error.message — see updateSiteEspConfigAction above.
      error: "Failed to resolve ESP configuration divergence",
    };
  }
}

export type TestSiteBeehiivConnectionResult = BeehiivConnectionResult & {
  success: boolean;
  error?: string;
};

/**
 * Test Beehiiv using deployment env API key + site (or provided) publication id.
 * Never returns the key value.
 */
export async function testSiteBeehiivConnectionAction(
  publicationId?: string | null,
): Promise<TestSiteBeehiivConnectionResult> {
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

    const result = await testBeehiivConnection({
      publicationId: publicationId?.trim() || null,
    });

    return {
      success: result.status === "connected",
      status: result.status,
      message: result.message,
      ...(result.status !== "connected" ? { error: result.message } : {}),
    };
  } catch (error) {
    log.error("Site Beehiiv connection test failed:", error instanceof Error ? error.message : "unknown error");
    return {
      success: false,
      status: "error",
      // Never surface error.message — see updateSiteEspConfigAction above.
      message: "Beehiiv connection test failed",
      error: "Beehiiv connection test failed",
    };
  }
}
