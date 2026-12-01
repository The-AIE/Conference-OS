/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "@/lib/db";
import type { EspProvider } from "@prisma/client";
import { getEspProvider } from "@/lib/esp/index";
import type {
  AddContactParams,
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
import { openRegistrationAnswerForReport } from "@/lib/registration-answer-encryption";
import {
  resolveEspBinding,
  type SiteEspBinding,
} from "@/lib/site-integration-settings";

/** Configurable field mapping applies only to Beehiiv. */
const FIELD_MAPPING_INTEGRATION_ID = "beehiiv";

/**
 * Resolve extra Beehiiv fields from event mappings. Return undefined when none apply so callers
 * leave customFields unset for events that have not opted in.
 */
async function resolveMappedCustomFields(
  config: unknown,
  registration: {
    eventId: string;
    id: string;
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

  // Match the editor's active-question catalog so deactivated questions cannot remain eligible only
  // in the runtime path. The permanent question-mapping policy below still excludes their answers.
  const questions = await prisma.registrationQuestion.findMany({
    where: { eventId: registration.eventId, active: true },
    select: { id: true, label: true },
  });
  // Keep question mapping permanently disabled under the consent policy documented by
  // CUSTOM_QUESTION_MAPPING_ENABLED in field-mapping.ts.
  const catalog = buildSourceFieldCatalog(
    CUSTOM_QUESTION_MAPPING_ENABLED ? questions : [],
  );
  const allowedSourceKeys = new Set(catalog.map((f) => f.key));

  const mappings = parseStoredFieldMappings(rawMappings, allowedSourceKeys);
  if (mappings.length === 0) return undefined;

  const questionById = new Map(questions.map(question => [question.id, question]));
  const sourceData = buildSourceData({
    ...registration,
    answers: registration.answers.filter(answer => questionById.has(answer.questionId)).map((answer) => ({
      ...answer,
      value: openRegistrationAnswerForReport(answer.value, {
        registrationId: registration.id, questionId: answer.questionId,
        question: { label: questionById.get(answer.questionId)?.label ?? "" },
      }),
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

    // Reuse the binding resolved once by bulkSyncEvent instead of resolving it again for every
    // registration.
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

    // Use the resolved site-wide ESP binding; event columns serve only as fallback configuration.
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

    // Read Beehiiv field mappings and signup routing from their shared EventIntegration row once. Skip
    // this provider-specific query entirely for Kit and Mailchimp.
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
          id: registration.id,
          ticketType: registration.ticketType,
          checkInAt: registration.checkInAt,
          answers: registration.answers,
        },
      );

      // Ignore missing or malformed routing configuration during parsing so optional tags do not block
      // sync. Database lookup failures above still fail the sync and are not covered by this fallback.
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

      // Update mapped custom fields for existing contacts as well as newly added contacts so repeat
      // attendees receive current mapped data.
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
    // Load the event before resolving its effective site-wide ESP configuration.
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

    // Reuse the resolved ESP binding for every registration in the batch.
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
