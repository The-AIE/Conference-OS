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

interface MailchimpMember {
  id: string;
  email_address: string;
  merge_fields?: Record<string, string>;
  tags?: Array<{ name: string }>;
  status: string;
}

interface MailchimpApiError {
  title?: string;
  detail?: string;
  errors?: Array<{ message: string }>;
}

interface MailchimpProviderOptions {
  /** Override list/audience id (defaults to MAILCHIMP_LIST_ID). */
  listId?: string | null;
}

export class MailchimpProvider implements EspProviderInterface {
  private apiKey: string;
  private serverPrefix: string;
  private listIdOverride: string | null;

  constructor(options: MailchimpProviderOptions = {}) {
    const apiKey = process.env.MAILCHIMP_API_KEY;
    const serverPrefix = process.env.MAILCHIMP_SERVER_PREFIX;

    if (!apiKey || !serverPrefix) {
      throw new Error(
        "MAILCHIMP_API_KEY and MAILCHIMP_SERVER_PREFIX environment variables are required"
      );
    }

    this.apiKey = apiKey;
    this.serverPrefix = serverPrefix;
    this.listIdOverride = options.listId?.trim() || null;
  }

  private getBaseUrl(): string {
    return `https://${this.serverPrefix}.api.mailchimp.com/3.0`;
  }

  private getAuthHeader(): string {
    return "Basic " + Buffer.from(`anystring:${this.apiKey}`).toString("base64");
  }

  private async request<T>(
    method: string,
    endpoint: string,
    body?: unknown
  ): Promise<T> {
    const url = `${this.getBaseUrl()}${endpoint}`;
    const headers: HeadersInit = {
      Authorization: this.getAuthHeader(),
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
      let errorMessage = `Mailchimp API error: ${response.status}`;
      try {
        const error = (await response.json()) as MailchimpApiError;
        errorMessage = error.detail || error.title || errorMessage;
      } catch {
        // Continue with default error message
      }
      throw new Error(errorMessage);
    }

    return response.json() as Promise<T>;
  }

  private getListId(): string {
    const listId = this.listIdOverride || process.env.MAILCHIMP_LIST_ID;
    if (!listId) {
      throw new Error("MAILCHIMP_LIST_ID environment variable is required");
    }
    return listId;
  }

  async addContact(params: AddContactParams): Promise<EspContactResult> {
    const listId = this.getListId();
    const payload = {
      email_address: params.email,
      status: "subscribed",
      merge_fields: {
        FNAME: params.firstName,
        LNAME: params.lastName,
        ORGANIZATION: params.organization,
        JOB_TITLE: params.jobTitle,
        EVENT_SLUG: params.eventSlug,
        ...params.customFields,
      },
      tags: params.tags.map((tag) => ({ name: tag, status: "active" })),
    };

    const response = await this.request<MailchimpMember>(
      "POST",
      `/lists/${listId}/members`,
      payload
    );

    return {
      externalId: response.id,
      email: response.email_address,
    };
  }

  async updateContact(params: UpdateContactParams): Promise<EspContactResult> {
    // Get contact first
    const contact = await this.getContact(params.email);
    if (!contact) {
      throw new Error(`Contact with email ${params.email} not found`);
    }

    const listId = this.getListId();
    const payload: Record<string, unknown> = {};

    if (params.tags) {
      payload.tags = params.tags.map((tag) => ({ name: tag, status: "active" }));
    }

    if (params.customFields) {
      payload.merge_fields = params.customFields;
    }

    const response = await this.request<MailchimpMember>(
      "PATCH",
      `/lists/${listId}/members/${contact.externalId}`,
      payload
    );

    return {
      externalId: response.id,
      email: response.email_address,
    };
  }

  async applyTag(contactId: string, tag: string): Promise<void> {
    const listId = this.getListId();
    await this.request(
      "POST",
      `/lists/${listId}/members/${contactId}/tags`,
      { tags: [{ name: tag, status: "active" }] }
    );
  }

  async removeTag(contactId: string, tag: string): Promise<void> {
    const listId = this.getListId();
    await this.request(
      "POST",
      `/lists/${listId}/members/${contactId}/tags`,
      { tags: [{ name: tag, status: "inactive" }] }
    );
  }

  /**
   * Page subscribed member emails for bulk sends (#1248 thank-you).
   * Bounded by `limit`; never logs addresses. Optional on EspProviderInterface.
   */
  async listActiveEmails(opts: { limit: number }): Promise<string[]> {
    const limit = Math.max(1, Math.min(Math.floor(opts.limit) || 1, 1000));
    const listId = this.getListId();
    const emails: string[] = [];
    let offset = 0;
    const count = Math.min(100, limit);

    while (emails.length < limit) {
      const response = await this.request<{
        members?: Array<{ email_address?: string; status?: string }>;
        total_items?: number;
      }>(
        "GET",
        `/lists/${listId}/members?status=subscribed&count=${count}&offset=${offset}`
      );
      const members = Array.isArray(response.members) ? response.members : [];
      if (members.length === 0) break;
      for (const member of members) {
        if (
          typeof member.email_address === "string" &&
          member.email_address.trim()
        ) {
          emails.push(member.email_address.trim());
          if (emails.length >= limit) break;
        }
      }
      offset += members.length;
      if (
        typeof response.total_items === "number" &&
        offset >= response.total_items
      ) {
        break;
      }
      if (members.length < count) break;
    }

    return emails;
  }

  async getContact(email: string): Promise<EspContact | null> {
    try {
      const listId = this.getListId();
      // Mailchimp uses subscriber hash (MD5 of lowercase email)
      const crypto = await import("crypto");
      const subscriberHash = crypto
        .createHash("md5")
        .update(email.toLowerCase())
        .digest("hex");

      const response = await this.request<MailchimpMember>(
        "GET",
        `/lists/${listId}/members/${subscriberHash}`
      );

      return {
        externalId: response.id,
        email: response.email_address,
        tags: response.tags?.map((t) => t.name) || [],
        customFields: (response.merge_fields as Record<string, string>) || {},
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
