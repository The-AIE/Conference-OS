/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import type { EspProvider } from "@prisma/client";
import { getEspProvider } from "@/lib/esp/index";
import type {
  AddContactParams,
  EspProviderInterface,
} from "@/lib/esp/index";
import {
  applyFieldMapping,
  buildSourceData,
  buildSourceFieldCatalog,
  CUSTOM_QUESTION_MAPPING_ENABLED,
  parseStoredFieldMappings,
} from "@/lib/esp/field-mapping";
import {
  reconstructSignupRoutingConfig,
  registrationSignupFlowTags,
} from "@/lib/esp/signup-routing";
import { openRegistrationAnswerValue } from "@/lib/registration-answer-encryption";
import {
  resolveEspBinding,
  type SiteEspBinding,
} from "@/lib/site-integration-settings";

/** Only Beehiiv has a configurable field-mapping engine today (#80). */
const FIELD_MAPPING_INTEGRATION_ID = "beehiiv";

/**
 * Compute the extra Beehiiv custom fields for one registration from its
 * event's configured field mappings (#80). Returns `undefined` — not `{}`
 * — when the event has no mappings configured, so callers can leave
 * `AddContactParams.customFields`/`UpdateContactParams.customFields`
 * unset exactly as before this feature existed (zero behavior change for
 * every event that hasn't opted in).
 */
async function resolveMappedCustomFields(
  config: unknown,
  registration: {
    eventId: string;
    ticketType: { name: string };
    checkInAt: Date | null;
    answers: readonly { questionId: string; value: unknown }[];
  },
): Promise<Record<string, string> | undefined> {
  const rawMappings = (config as Record<string, unknown> | null)
    ?.fieldMappings;
  if (!Array.isArray(rawMappings) || rawMappings.length === 0) {
    return undefined;
  }

  // `active: true` matches the admin editor's own catalog exactly (#80
  // code review) — without this filter, deactivating a question hides its
  // mapping row from the organizer's editor (parseStoredFieldMappings
  // there drops it) while this runtime path kept treating the stored rule
  // as valid and continued syncing its old answers, an invisible-to-the-
  // organizer behavior mismatch between "looks removed" and "still syncs."
  const questions = await prisma.registrationQuestion.findMany({
    where: { eventId: registration.eventId, active: true },
    select: { id: true, label: true },
  });
  // Permanently disabled (issue #989) — see
  // CUSTOM_QUESTION_MAPPING_ENABLED's doc comment in field-mapping.ts.
  const catalog = buildSourceFieldCatalog(
    CUSTOM_QUESTION_MAPPING_ENABLED ? questions : [],
  );
  const allowedSourceKeys = new Set(catalog.map((f) => f.key));

  const mappings = parseStoredFieldMappings(rawMappings, allowedSourceKeys);
  if (mappings.length === 0) return undefined;

  const sourceData = buildSourceData({
    ...registration,
    answers: registration.answers.map((answer) => ({
      ...answer,
      value: openRegistrationAnswerValue(answer.value),
    })),
  });
  const customFields = applyFieldMapping(sourceData, mappings);
  return Object.keys(customFields).length > 0 ? customFields : undefined;
}

interface SyncResult {
  success: boolean;
  espContactId?: string;
  error?: string;
}

interface BulkSyncResult {
  total: number;
  synced: number;
  failed: number;
  errors: Array<{
    registrationId: string;
    error: string;
  }>;
}

export async function syncRegistration(
  registrationId: string,
  preResolvedBinding?: SiteEspBinding,
): Promise<SyncResult> {
  // Captured once the registration/event are loaded so the catch block can
  // log which event/provider a failed sync belongs to (the `registration`
  // const below is scoped to the try block and isn't visible in catch).
  let eventContext: { id: string; espProvider: EspProvider | null } | null = null;

  try {
    // Get registration with related event and ticket type
    const registration = await prisma.registration.findUnique({
      where: { id: registrationId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        organization: true,
        jobTitle: true,
        espSynced: true,
        checkInAt: true,
        answers: {
          select: { questionId: true, value: true },
        },
        event: {
          select: {
            id: true,
            slug: true,
            espProvider: true,
            espListId: true,
            espEnabled: true,
          },
        },
        ticketType: {
          select: {
            name: true,
          },
        },
      },
    });

    if (!registration) {
      return {
        success: false,
        error: "Registration not found",
      };
    }

    // bulkSyncEvent pre-resolves once for the event and threads the binding
    // in so an N-registration bulk sync does not re-resolve N times (#1253).
    const espBinding =
      preResolvedBinding ??
      (await resolveEspBinding({
        eventFallback: {
          espEnabled: registration.event.espEnabled,
          espProvider: registration.event.espProvider,
          espListId: registration.event.espListId,
        },
      }));

    eventContext = {
      id: registration.event.id,
      espProvider: espBinding.espProvider,
    };

    // Site-wide ESP binding (#658); event columns are dual-read fallback only.
    if (
      !espBinding.espEnabled ||
      !espBinding.espProvider ||
      !espBinding.espListId
    ) {
      return {
        success: false,
        error: "ESP not configured for this deployment",
      };
    }

    // Get the ESP provider instance
    const provider = await getEspProvider(
      espBinding.espProvider,
      espBinding.espListId
    );
    if (!provider) {
      return {
        success: false,
        error: `ESP provider ${espBinding.espProvider} not available`,
      };
    }

    // Configurable field-mapping (#80) and optional registration
    // signup-flow tags (#79) are both Beehiiv-specific and both live under
    // the SAME EventIntegration row (integrationId "beehiiv", different
    // keys of the same `config` JSON blob) — fetch it ONCE and derive both
    // from that single read instead of two separate queries against the
    // identical row. Gated behind BEEHIIV so Kit/Mailchimp syncs never pay
    // for a query that can only ever return undefined/empty for them.
    let mappedCustomFields: Record<string, string> | undefined;
    let registrationFlowTags: string[] = [];
    if (espBinding.espProvider === "BEEHIIV") {
      const integration = await prisma.eventIntegration.findUnique({
        where: {
          eventId_integrationId: {
            eventId: registration.event.id,
            integrationId: FIELD_MAPPING_INTEGRATION_ID,
          },
        },
        select: { config: true },
      });

      mappedCustomFields = await resolveMappedCustomFields(
        integration?.config,
        {
          eventId: registration.event.id,
          ticketType: registration.ticketType,
          checkInAt: registration.checkInAt,
          answers: registration.answers,
        },
      );

      // #79: fail-open on the PARSING step only — missing/malformed
      // routing config never blocks ESP sync or registration. The fetch
      // above is unguarded (matches #80's pre-existing behavior of
      // propagating a DB read failure to fail the whole sync); parsing an
      // already-successfully-fetched JSON blob is not expected to throw,
      // but this keeps the same defensive posture #79 shipped with.
      try {
        const routing = reconstructSignupRoutingConfig(
          (integration?.config as Record<string, unknown> | null)?.signupRouting,
        );
        registrationFlowTags = registrationSignupFlowTags(
          routing?.registrationSignupFlowId,
        );
      } catch {
        registrationFlowTags = [];
      }
    }

    const tags = [
      registration.ticketType.name,
      ...registrationFlowTags,
    ].filter((t, i, arr) => t && arr.indexOf(t) === i);

    // Prepare contact parameters
    const contactParams: AddContactParams = {
      email: registration.email,
      firstName: registration.firstName,
      lastName: registration.lastName,
      organization: registration.organization || "",
      jobTitle: registration.jobTitle || "",
      eventSlug: registration.event.slug,
      tags,
      ...(mappedCustomFields ? { customFields: mappedCustomFields } : {}),
    };

    // Check if contact already exists
    const existingContact = await provider.getContact(registration.email);

    let espContactId: string;

    if (existingContact) {
      // Update existing contact with new tag
      try {
        for (const tag of tags) {
          await provider.applyTag(existingContact.externalId, tag);
        }
        espContactId = existingContact.externalId;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Unknown error";
        throw new Error(`Failed to apply tag: ${errorMessage}`);
      }

      // Push configured field mappings to the existing contact too (#80).
      // Previously this branch never wrote custom fields at all, so an
      // already-synced repeat attendee/speaker would never receive any
      // mapped data — only brand-new contacts would, via addContact below.
      if (mappedCustomFields) {
        try {
          await provider.updateContact({
            email: registration.email,
            customFields: mappedCustomFields,
          });
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : "Unknown error";
          throw new Error(`Failed to update mapped fields: ${errorMessage}`);
        }
      }
    } else {
      // Add new contact
      try {
        const result = await provider.addContact(contactParams);
        espContactId = result.externalId;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Unknown error";
        throw new Error(`Failed to add contact: ${errorMessage}`);
      }
    }

    // Log sync to EspSync table
    await prisma.espSync.create({
      data: {
        eventId: registration.event.id,
        provider: espBinding.espProvider,
        direction: "OUTBOUND",
        recordType: "REGISTRATION",
        recordId: registrationId,
        espContactId,
        status: "SUCCESS",
      },
    });

    // Mark registration as synced
    await prisma.registration.update({
      where: { id: registrationId },
      data: { espSynced: true },
    });

    return {
      success: true,
      espContactId,
    };
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";

    // Log failed sync — only if we know which event/provider this belongs
    // to; EspSync.provider is a required enum with no "unknown" member, so
    // there's nothing valid to write when the registration lookup itself
    // failed before eventContext was captured.
    if (eventContext?.espProvider) {
      await prisma.espSync.create({
        data: {
          eventId: eventContext.id,
          provider: eventContext.espProvider,
          direction: "OUTBOUND",
          recordType: "REGISTRATION",
          recordId: registrationId,
          status: "FAILED",
          errorMessage,
        },
      });
    }

    return {
      success: false,
      error: errorMessage,
    };
  }
}

export async function bulkSyncEvent(eventSlug: string): Promise<BulkSyncResult> {
  try {
    // Get event and resolve site-wide ESP configuration (#658)
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: {
        id: true,
        slug: true,
        espProvider: true,
        espListId: true,
        espEnabled: true,
      },
    });

    if (!event) {
      return {
        total: 0,
        synced: 0,
        failed: 0,
        errors: [{ registrationId: "", error: "Event not found" }],
      };
    }

    const espBinding = await resolveEspBinding({
      eventFallback: {
        espEnabled: event.espEnabled,
        espProvider: event.espProvider,
        espListId: event.espListId,
      },
    });

    if (
      !espBinding.espEnabled ||
      !espBinding.espProvider ||
      !espBinding.espListId
    ) {
      return {
        total: 0,
        synced: 0,
        failed: 0,
        errors: [
          {
            registrationId: "",
            error: "ESP not configured for this deployment",
          },
        ],
      };
    }

    // Get all unsynced registrations for the event
    const registrations = await prisma.registration.findMany({
      where: {
        eventId: event.id,
        espSynced: false,
      },
      select: {
        id: true,
      },
    });

    const result: BulkSyncResult = {
      total: registrations.length,
      synced: 0,
      failed: 0,
      errors: [],
    };

    // Sync each registration (reuse the binding resolved above — #1253)
    for (const registration of registrations) {
      const syncResult = await syncRegistration(registration.id, espBinding);
      if (syncResult.success) {
        result.synced++;
      } else {
        result.failed++;
        result.errors.push({
          registrationId: registration.id,
          error: syncResult.error || "Unknown error",
        });
      }
    }

    return result;
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";

    return {
      total: 0,
      synced: 0,
      failed: 0,
      errors: [{ registrationId: "", error: errorMessage }],
    };
  }
}
