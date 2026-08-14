/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type {
  EspProviderInterface,
  AddContactParams,
  UpdateContactParams,
  EspContactResult,
  EspContact,
} from "@/lib/esp/index";

interface KitSubscriber {
  id: string;
  email_address: string;
  first_name?: string;
  last_name?: string;
  custom_fields?: Record<string, string>;
  tags?: string[];
}

interface KitApiError {
  error_message?: string;
  message?: string;
}

export class KitProvider implements EspProviderInterface {
  private apiKey: string;
  private baseUrl = "https://api.kit.com/v4";

  constructor() {
    const apiKey = process.env.KIT_API_KEY;

    if (!apiKey) {
      throw new Error("KIT_API_KEY environment variable is required");
    }

    this.apiKey = apiKey;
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
      "X-Kit-API-Version": "1.0",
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
      let errorMessage = `Kit API error: ${response.status}`;
      try {
        const error = (await response.json()) as KitApiError;
        errorMessage = error.error_message || error.message || errorMessage;
      } catch {
        // Continue with default error message
      }
      throw new Error(errorMessage);
    }

    return response.json() as Promise<T>;
  }

  async addContact(params: AddContactParams): Promise<EspContactResult> {
    const payload = {
      email_address: params.email,
      first_name: params.firstName,
      last_name: params.lastName,
      custom_fields: {
        organization: params.organization,
        job_title: params.jobTitle,
        event_slug: params.eventSlug,
        ...params.customFields,
      },
      tags: params.tags,
    };

    const response = await this.request<{ subscriber: KitSubscriber }>(
      "POST",
      "/subscribers",
      payload
    );

    return {
      externalId: response.subscriber.id,
      email: response.subscriber.email_address,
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
      payload.custom_fields = params.customFields;
    }

    const response = await this.request<{ subscriber: KitSubscriber }>(
      "PATCH",
      `/subscribers/${contact.externalId}`,
      payload
    );

    return {
      externalId: response.subscriber.id,
      email: response.subscriber.email_address,
    };
  }

  async applyTag(contactId: string, tag: string): Promise<void> {
    await this.request(
      "POST",
      `/subscribers/${contactId}/tags`,
      { tag }
    );
  }

  async removeTag(contactId: string, tag: string): Promise<void> {
    await this.request(
      "DELETE",
      `/subscribers/${contactId}/tags/${encodeURIComponent(tag)}`,
      {}
    );
  }

  async getContact(email: string): Promise<EspContact | null> {
    try {
      const response = await this.request<{ subscriber?: KitSubscriber | null }>(
        "GET",
        `/subscribers?email_address=${encodeURIComponent(email)}`
      );

      if (!response.subscriber) {
        return null;
      }

      const contact = response.subscriber;

      return {
        externalId: contact.id,
        email: contact.email_address,
        tags: contact.tags || [],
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
