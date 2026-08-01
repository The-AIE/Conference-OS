/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import {
  EspProviderInterface,
  AddContactParams,
  UpdateContactParams,
  EspContactResult,
  EspContact,
} from "@/lib/esp/index";

interface BeehiivContact {
  id: string;
  email: string;
  first_name?: string;
  last_name?: string;
  custom_fields?: Record<string, unknown>;
  tags?: Array<{ tag: string }>;
}

interface BeehiivApiError {
  message: string;
  errors?: Record<string, string[]>;
}

interface BeehiivCustomFieldEntry {
  name: string;
  value: string;
}

/**
 * Beehiiv's subscription create/update endpoints expect `custom_fields` as
 * an ARRAY of `{ name, value }` objects, not a keyed object (verified
 * against https://developers.beehiiv.com/api-reference/subscriptions/create
 * and .../subscriptions/patch — #80 code review). Sending a keyed object
 * (the pre-#80 shape this file used for organization/job_title/event_slug)
 * fails to match that contract; Beehiiv's own docs also note fields whose
 * name doesn't already exist in the publication are silently discarded —
 * inline "create the field in Beehiiv if missing" isn't built (tracked as
 * follow-up), so a mapped/hardcoded field only actually lands if an admin
 * has already created a matching custom field in the Beehiiv dashboard.
 */
function toCustomFieldsArray(
  fields: Record<string, string | undefined>,
): BeehiivCustomFieldEntry[] {
  return Object.entries(fields)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([name, value]) => ({ name, value }));
}

export type BeehiivProviderOptions = {
  /** Override publication/list id (defaults to BEEHIIV_PUBLICATION_ID). */
  publicationId?: string | null;
  /** Override API key (defaults to BEEHIIV_API_KEY). Never log this value. */
  apiKey?: string | null;
};

export class BeehiivProvider implements EspProviderInterface {
  private apiKey: string;
  private publicationId: string;
  private baseUrl = "https://api.beehiiv.com/v2";

  constructor(options: BeehiivProviderOptions = {}) {
    const apiKey = options.apiKey?.trim() || process.env.BEEHIIV_API_KEY?.trim();
    const publicationId =
      options.publicationId?.trim() ||
      process.env.BEEHIIV_PUBLICATION_ID?.trim();

    if (!apiKey || !publicationId) {
      throw new Error(
        "BEEHIIV_API_KEY and BEEHIIV_PUBLICATION_ID environment variables are required"
      );
    }

    this.apiKey = apiKey;
    this.publicationId = publicationId;
  }

  private async request<T>(
    method: string,
    endpoint: string,
    body?: unknown
  ): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;
    const headers: HeadersInit = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
    };

    const options: RequestInit = {
      method,
      headers,
    };

    if (body) {
      options.body = JSON.stringify(body);
    }

    const response = await fetch(url, options);

    if (!response.ok) {
      let errorMessage = `Beehiiv API error: ${response.status}`;
      try {
        const error = (await response.json()) as BeehiivApiError;
        errorMessage = error.message || errorMessage;
      } catch {
        // Continue with default error message
      }
      throw new Error(errorMessage);
    }

    return response.json() as Promise<T>;
  }

  async addContact(params: AddContactParams): Promise<EspContactResult> {
    const payload = {
      email: params.email,
      first_name: params.firstName,
      last_name: params.lastName,
      custom_fields: toCustomFieldsArray({
        organization: params.organization,
        job_title: params.jobTitle,
        event_slug: params.eventSlug,
        ...params.customFields,
      }),
      tags: params.tags,
    };

    const response = await this.request<{ data: BeehiivContact }>(
      "POST",
      `/publications/${this.publicationId}/subscriptions`,
      payload
    );

    return {
      externalId: response.data.id,
      email: response.data.email,
    };
  }

  async updateContact(params: UpdateContactParams): Promise<EspContactResult> {
    // Get contact first
    const contact = await this.getContact(params.email);
    if (!contact) {
      throw new Error(`Contact with email ${params.email} not found`);
    }

    const payload: Record<string, unknown> = {};

    if (params.tags) {
      payload.tags = params.tags;
    }

    if (params.customFields) {
      payload.custom_fields = toCustomFieldsArray(params.customFields);
    }

    const response = await this.request<{ data: BeehiivContact }>(
      "PATCH",
      `/publications/${this.publicationId}/subscriptions/${contact.externalId}`,
      payload
    );

    return {
      externalId: response.data.id,
      email: response.data.email,
    };
  }

  async applyTag(contactId: string, tag: string): Promise<void> {
    await this.request(
      "POST",
      `/publications/${this.publicationId}/subscriptions/${contactId}/tags`,
      { tag }
    );
  }

  async removeTag(contactId: string, tag: string): Promise<void> {
    await this.request(
      "DELETE",
      `/publications/${this.publicationId}/subscriptions/${contactId}/tags/${encodeURIComponent(tag)}`,
      {}
    );
  }

  async getContact(email: string): Promise<EspContact | null> {
    try {
      const response = await this.request<{ data: BeehiivContact[] }>(
        "GET",
        `/publications/${this.publicationId}/subscriptions?email=${encodeURIComponent(email)}`
      );

      if (!response.data || response.data.length === 0) {
        return null;
      }

      const contact = response.data[0];

      return {
        externalId: contact.id,
        email: contact.email,
        tags: contact.tags?.map((t) => t.tag) || [],
        customFields: (contact.custom_fields as Record<string, string>) || {},
      };
    } catch (error) {
      // Return null for not found instead of throwing
      if (
        error instanceof Error &&
        error.message.includes("404")
      ) {
        return null;
      }
      throw error;
    }
  }
}
