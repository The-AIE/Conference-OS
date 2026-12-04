/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type {
  EspProviderInterface,
  AddContactParams,
  UpdateContactParams,
  EspContactResult,
  EspContact,
} from "@/lib/esp/index";

interface BeehiivContact {
  id: string;
  email: string;
  status?: string;
  first_name?: string;
  last_name?: string;
  // Beehiiv's real GET/list subscription response returns this as an ARRAY
  // of `{ name, value }` objects (same shape as the create/update request
  // body), not a keyed object — see `fromCustomFieldsArray()` below. Typed
  // `unknown` rather than the array shape so a malformed/unexpected response
  // is parsed defensively instead of trusted at the type level.
  custom_fields?: unknown;
  // Beehiiv documents subscription tags as an array of strings in
  // https://developers.beehiiv.com/api-reference/subscriptions/index.
  tags?: unknown;
}

interface BeehiivApiError {
  message: string;
  errors?: Record<string, string[]>;
}

interface BeehiivSignupFlowStep {
  url?: string;
  external?: boolean;
  modal_param?: string;
}

interface BeehiivSignupFlowRaw {
  id: string;
  name: string;
  default?: boolean;
  steps?: BeehiivSignupFlowStep[];
}

interface BeehiivSubscribeFormRaw {
  id: string;
  name: string;
  editor_url?: string;
}

/**
 * Summarize an ordered signup flow for the UI. entryUrl is its first step URL, or null when no
 * usable first step exists.
 */
export interface BeehiivSignupFlowSummary {
  id: string;
  name: string;
  isDefault: boolean;
  entryUrl: string | null;
}

/**
 * Expose the form's authenticated Beehiiv editor URL for organizer review. This API supplies no
 * public embed URL, so editorUrl must never embed a form or redirect an attendee.
 */
export interface BeehiivSubscribeFormSummary {
  id: string;
  name: string;
  editorUrl: string | null;
}

function firstStepUrl(steps: BeehiivSignupFlowStep[] | undefined): string | null {
  const url = steps?.[0]?.url;
  return typeof url === "string" && url.trim() ? url.trim() : null;
}

interface BeehiivCustomFieldEntry {
  name: string;
  value: string;
}

/**
 * Serialize custom_fields as an array of name/value objects, matching
 * https://developers.beehiiv.com/api-reference/subscriptions/create and the patch endpoint. Beehiiv
 * discards unknown field names, so an administrator must create each target field in the
 * publication first.
 */
function toCustomFieldsArray(
  fields: Record<string, string | undefined>,
): BeehiivCustomFieldEntry[] {
  return Object.entries(fields)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([name, value]) => ({ name, value }));
}

/**
 * Parse Beehiiv's name/value array into EspContact.customFields, reversing toCustomFieldsArray().
 * Use Object.fromEntries so an external __proto__ field becomes an own property without
 * prototype-assignment hazards.
 */
function fromCustomFieldsArray(fields: unknown): Record<string, string> {
  if (!Array.isArray(fields)) {
    return {};
  }
  const entries = fields
    .filter(
      (entry): entry is BeehiivCustomFieldEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).name === "string" &&
        typeof (entry as Record<string, unknown>).value === "string",
    )
    .map((entry): [string, string] => [entry.name, entry.value]);
  return Object.fromEntries(entries);
}

/**
 * Accept Beehiiv's documented string-array tag shape and drop malformed containers or non-string
 * entries. Match the defensive handling used for custom_fields; see
 * https://developers.beehiiv.com/api-reference/subscriptions/index.
 */
function parseTagsArray(tags: unknown): string[] {
  if (!Array.isArray(tags)) {
    return [];
  }
  return tags.filter((t): t is string => typeof t === "string");
}

export type BeehiivProviderOptions = {
  /** Override publication/list id (defaults to BEEHIIV_PUBLICATION_ID). */
  publicationId?: string | null;
  /** Override API key (defaults to BEEHIIV_API_KEY). Never log this value. */
  apiKey?: string | null;
  /**
   * Per-request timeout in ms (default 10s). `fetch` has no default
   * timeout, so without this a hung Beehiiv connection holds the calling
   * request open until the platform kills it. Public request paths
   * (`/api/subscribe`) should pass something much shorter.
   */
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 10_000;

export class BeehiivProvider implements EspProviderInterface {
  private apiKey: string;
  private publicationId: string;
  private timeoutMs: number;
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
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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
      signal: AbortSignal.timeout(this.timeoutMs),
    };

    if (body) {
      options.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await fetch(url, options);
    } catch (error) {
      // AbortSignal.timeout rejects with a TimeoutError DOMException whose
      // message says nothing about Beehiiv; make the origin explicit so a
      // slow publication is diagnosable from a log line alone.
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(
          `Beehiiv API timeout after ${this.timeoutMs}ms: ${method} ${endpoint}`
        );
      }
      throw error;
    }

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
      status: response.data.status,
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
      status: response.data.status,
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

  /**
   * List publication signup flows from GET /publications/{id}/signup_flows. Return an empty list for
   * an absent collection and propagate genuine API errors so callers decide how to surface them.
   */
  async listSignupFlows(): Promise<BeehiivSignupFlowSummary[]> {
    const response = await this.request<{
      signup_flows?: BeehiivSignupFlowRaw[];
    }>(
      "GET",
      `/publications/${this.publicationId}/signup_flows?per_page=100`
    );

    return (response.signup_flows ?? []).map((flow) => ({
      id: flow.id,
      name: flow.name,
      isDefault: Boolean(flow.default),
      entryUrl: firstStepUrl(flow.steps),
    }));
  }

  /** List publication subscribe forms using the same collection-response shape as signup flows. */
  async listSubscribeForms(): Promise<BeehiivSubscribeFormSummary[]> {
    const response = await this.request<{
      subscribe_forms?: BeehiivSubscribeFormRaw[];
    }>(
      "GET",
      `/publications/${this.publicationId}/subscribe_forms?per_page=100`
    );

    return (response.subscribe_forms ?? []).map((form) => ({
      id: form.id,
      name: form.name,
      editorUrl:
        typeof form.editor_url === "string" && form.editor_url.trim()
          ? form.editor_url.trim()
          : null,
    }));
  }

  async getContact(email: string): Promise<EspContact | null> {
    try {
      const response = await this.request<{ data: BeehiivContact[] }>(
        "GET",
        // Request expand[]=custom_fields because Beehiiv otherwise omits custom fields. Documentation:
        // https://developers.beehiiv.com/api-reference/subscriptions/index.
        `/publications/${this.publicationId}/subscriptions?email=${encodeURIComponent(email)}&expand[]=custom_fields`
      );

      if (!response.data || response.data.length === 0) {
        return null;
      }

      const contact = response.data[0];

      return {
        externalId: contact.id,
        email: contact.email,
        status: contact.status,
        tags: parseTagsArray(contact.tags),
        customFields: fromCustomFieldsArray(contact.custom_fields),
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

  /** Page active subscription emails for bulk sends up to the supplied limit. Never log addresses. */
  async listActiveEmails(opts: { limit: number }): Promise<string[]> {
    const limit = Math.max(1, Math.min(Math.floor(opts.limit) || 1, 1000));
    const emails: string[] = [];
    let page = 1;
    const perPage = Math.min(100, limit);

    while (emails.length < limit) {
      const response = await this.request<{
        data?: Array<{ email?: string; status?: string }>;
        page?: number;
        total_pages?: number;
      }>(
        "GET",
        `/publications/${this.publicationId}/subscriptions?status=active&per_page=${perPage}&page=${page}`
      );
      const rows = Array.isArray(response.data) ? response.data : [];
      if (rows.length === 0) break;
      for (const row of rows) {
        if (typeof row.email === "string" && row.email.trim()) {
          emails.push(row.email.trim());
          if (emails.length >= limit) break;
        }
      }
      const totalPages =
        typeof response.total_pages === "number" ? response.total_pages : page;
      if (page >= totalPages) break;
      page += 1;
    }

    return emails;
  }
}
