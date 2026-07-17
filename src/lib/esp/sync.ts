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
  registrationId: string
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

    eventContext = {
      id: registration.event.id,
      espProvider: registration.event.espProvider,
    };

    // Check if ESP is configured for the event
    if (
      !registration.event.espEnabled ||
      !registration.event.espProvider ||
      !registration.event.espListId
    ) {
      return {
        success: false,
        error: "ESP not configured for this event",
      };
    }

    // Get the ESP provider instance
    const provider = await getEspProvider(registration.event.espProvider);
    if (!provider) {
      return {
        success: false,
        error: `ESP provider ${registration.event.espProvider} not available`,
      };
    }

    // Prepare contact parameters
    const contactParams: AddContactParams = {
      email: registration.email,
      firstName: registration.firstName,
      lastName: registration.lastName,
      organization: registration.organization || "",
      jobTitle: registration.jobTitle || "",
      eventSlug: registration.event.slug,
      tags: [registration.ticketType.name],
    };

    // Check if contact already exists
    const existingContact = await provider.getContact(registration.email);

    let espContactId: string;

    if (existingContact) {
      // Update existing contact with new tag
      try {
        await provider.applyTag(
          existingContact.externalId,
          registration.ticketType.name
        );
        espContactId = existingContact.externalId;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Unknown error";
        throw new Error(`Failed to apply tag: ${errorMessage}`);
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
        provider: registration.event.espProvider,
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
    // Get event and check ESP configuration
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

    if (!event.espEnabled || !event.espProvider || !event.espListId) {
      return {
        total: 0,
        synced: 0,
        failed: 0,
        errors: [
          { registrationId: "", error: "ESP not configured for this event" },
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

    // Sync each registration
    for (const registration of registrations) {
      const syncResult = await syncRegistration(registration.id);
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
