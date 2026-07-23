/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export interface AddContactParams {
  email: string;
  firstName: string;
  lastName: string;
  organization?: string;
  jobTitle?: string;
  eventSlug: string;
  tags: string[];
  customFields?: Record<string, string>;
}

export interface UpdateContactParams {
  email: string;
  tags?: string[];
  customFields?: Record<string, string>;
}

export interface EspContactResult {
  externalId: string;
  email: string;
}

export interface EspContact {
  externalId: string;
  email: string;
  tags: string[];
  customFields: Record<string, string>;
}

export interface EspProviderInterface {
  addContact(params: AddContactParams): Promise<EspContactResult>;
  updateContact(params: UpdateContactParams): Promise<EspContactResult>;
  applyTag(contactId: string, tag: string): Promise<void>;
  removeTag(contactId: string, tag: string): Promise<void>;
  getContact(email: string): Promise<EspContact | null>;
}

export async function getEspProvider(
  provider: string
): Promise<EspProviderInterface | null> {
  try {
    switch (provider) {
      case "BEEHIIV": {
        const { BeehiivProvider } = await import(
          "@/lib/esp/providers/beehiiv"
        );
        return new BeehiivProvider();
      }
      case "KIT": {
        const { KitProvider } = await import("@/lib/esp/providers/kit");
        return new KitProvider();
      }
      case "MAILCHIMP": {
        const { MailchimpProvider } = await import(
          "@/lib/esp/providers/mailchimp"
        );
        return new MailchimpProvider();
      }
      case "ACTIVECAMPAIGN":
        return null;
      case "HUBSPOT":
        return null;
      case "SENDGRID":
        return null;
      default:
        return null;
    }
  } catch (error) {
    const { createLogger } = await import("@/lib/logger");
    createLogger("esp").error(
      `Failed to initialize ESP provider ${provider}`,
      error,
      { code: "ERR_INT_003", provider }
    );
    return null;
  }
}
