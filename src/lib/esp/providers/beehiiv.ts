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
  // Beehiiv's real subscription response documents `tags` as a plain array
  // of strings (`["Premium", "Basic", ...]`), not an array of `{ tag }`
  // objects — verified against
  // https://developers.beehiiv.com/api-reference/subscriptions/index (#1016).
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
 * Simplified, UI-facing summary of a Beehiiv signup flow (#79, backlog
 * B38) — an organizer-configured ordered set of URLs a new subscriber is
 * stepped through after subscribing. `entryUrl` is the first step's own
 * URL (the destination this codebase can safely redirect a browser to
 * after a successful subscribe); `null` when the flow has no steps or the
 * first step's URL doesn't parse.
 */
export interface BeehiivSignupFlowSummary {
  id: string;
  name: string;
  isDefault: boolean;
  entryUrl: string | null;
}

/**
 * Simplified, UI-facing summary of a Beehiiv subscribe form (#79). Beehiiv
 * does not return a public embed URL for a subscribe form via this API —
 * only `editorUrl` (an authenticated `app.beehiiv.com` dashboard link,
 * useful for an organizer to review/edit the form, never for embedding or
 * redirecting an attendee).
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

/**
 * Inverse of `toCustomFieldsArray()` — parses Beehiiv's real GET/list
 * subscription response shape (an array of `{ name, value }` objects) back
 * into a keyed `Record<string, string>` for `EspContact.customFields`
 * (#987, found during #80's cross-vendor review: the prior code cast the
 * response directly as a keyed object, which doesn't match Beehiiv's real
 * wire shape and produced an effectively empty/garbage object on every
 * read).
 *
 * Built via `Object.fromEntries()` rather than a bracket-assignment loop —
 * `name` comes straight off an external API response, so it must be
 * resistant to a `"__proto__"`-named field the same way #988's
 * `buildKeyedMap()` is (a bracket-assigned `"__proto__"` key silently no-ops
 * instead of becoming an own property; `Object.fromEntries` uses
 * `CreateDataProperty`, which doesn't have that hazard).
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
 * Beehiiv's real subscription response models `tags` as a plain array of
 * strings (e.g. `["Premium", "Basic", "Active"]`), not an array of
 * `{ tag: string }` objects — verified against
 * https://developers.beehiiv.com/api-reference/subscriptions/index (#1016).
 * Defensively drops a non-array response or any non-string entry rather
 * than throwing, matching this file's existing malformed-input handling
 * for `custom_fields` (#987/PR #1014).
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
   * List this publication's signup flows (#79, backlog B38). Real REST
   * shape verified against a live Beehiiv publication during development
   * (GET /publications/{id}/signup_flows — paginated, `signup_flows: []`).
   * Never throws for an empty/absent list; propagates on a genuine API
   * error so callers can decide how to surface it (this codebase's
   * existing convention — see `getContact`'s own 404-vs-throw split).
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

  /**
   * List this publication's subscribe forms (#79, backlog B38). Same
   * pagination shape as `listSignupFlows` (`subscribe_forms: []`).
   */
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
        // `custom_fields` is an OPTIONAL expansion on Beehiiv's real API —
        // omitting `expand[]=custom_fields` returns no custom_fields at all
        // on the subscription object, regardless of how the response is
        // parsed (verified against
        // https://developers.beehiiv.com/api-reference/subscriptions/index
        // — found by cross-vendor review during #987, a real gap in
        // addition to the wrong-shape parsing bug #987 was originally
        // filed for).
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

  /**
   * Page active subscription emails for bulk sends (#1248 thank-you).
   * Bounded by `limit`; never logs addresses. Optional on EspProviderInterface.
   */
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
