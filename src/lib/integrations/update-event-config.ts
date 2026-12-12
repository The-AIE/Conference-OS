/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { withSerializableRetry } from "@/lib/prisma-retry";
import { getAllowlistedConfigKeys, preserveKnownConfigKeys, sanitizeIntegrationConfig } from "./config-fields";

// Each adapter can replace only its own registered fields. Structured owners belong to Beehiiv.
type EventConfigUpdate =
  | { owner: "form"; integrationId: string; values: Record<string, unknown> }
  | { owner: "fieldMappings" | "signupRouting" | "cfpSubmissionTags"; integrationId: "beehiiv"; value: unknown };

/**
 * Call after event authorization and adapter validation. Provider I/O stays in the adapter.
 * Every attempt rereads and reconstructs storage through the existing field registry, then writes
 * only supplied owned fields. Omitted scalar/routing fields survive; supplied empty values clear.
 */
export async function updateEventIntegrationConfig(eventId: string, update: EventConfigUpdate) {
  return withSerializableRetry(async (tx) => {
    const { integrationId } = update;
    const where = { eventId_integrationId: { eventId, integrationId } };
    const existing = await tx.eventIntegration.findUnique({ where, select: { config: true } });
    let config = preserveKnownConfigKeys(existing?.config, integrationId);
    let formConfig: Record<string, string> = {};
    let rejectedKeys: string[] = [];

    if (update.owner === "form") {
      const sanitized = sanitizeIntegrationConfig(integrationId, update.values);
      formConfig = sanitized.config;
      rejectedKeys = sanitized.rejectedKeys;
      const ownKeys = getAllowlistedConfigKeys(integrationId);
      for (const key of Object.keys(update.values ?? {})) {
        if (ownKeys.has(key)) delete config[key];
      }
      config = { ...config, ...formConfig };
    } else {
      // Merge routing's two independently editable selections before reconstruction. The parser
      // discards unrecognized properties and removes explicit empty selections.
      const value = update.owner === "signupRouting"
        ? { ...(config.signupRouting as Record<string, unknown> | undefined), ...(update.value as Record<string, unknown>) }
        : update.value;
      delete config[update.owner];
      config = { ...config, ...preserveKnownConfigKeys({ [update.owner]: value }, integrationId) };
    }

    const stored = config as Prisma.InputJsonValue;
    const row = await tx.eventIntegration.upsert({
      where,
      create: { eventId, integrationId, enabled: false, config: stored },
      update: { config: stored },
      select: { eventId: true },
    });
    return { eventId: row.eventId, config, formConfig, rejectedKeys };
  });
}
