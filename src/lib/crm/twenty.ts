/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Twenty CRM adapter — REST + Bearer API key only.
 *
 * License boundary: Twenty is AGPL. ConferenceOS must never bundle, fork, or
 * vendor Twenty source. Integration is exclusively over the public HTTP API
 * of a workspace the organizer operates (self-hosted or Twenty Cloud).
 *
 * Rate limits (Twenty docs): 100 req/min, batch max 60 records/call.
 * Credentials: env-only by default (`TWENTY_API_KEY`, `TWENTY_BASE_URL`).
 * Per-event encrypted storage is Tier C — see docs/adr/002-twenty-credential-storage.md.
 */

import {
  TWENTY_BATCH_LIMITS,
  TWENTY_MAX_BATCH_SIZE,
  type CrmBatchLimits,
} from "@/lib/crm/batch";
import type {
  CrmAdapter,
  CrmConnectionTestResult,
  CrmPullQuery,
  CrmPullResult,
  CrmPulledRecord,
  CrmPushResult,
  CrmRecordPayload,
} from "@/lib/crm/adapter";

const DEFAULT_CLOUD_BASE_URL = "https://api.twenty.com";
const PLACEHOLDER_TOKEN =
  /(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i;

type Environment = Readonly<Record<string, string | undefined>>;

export function isTwentyConfigured(env: Environment = process.env): boolean {
  const token = env.TWENTY_API_KEY?.trim();
  return Boolean(token && !PLACEHOLDER_TOKEN.test(token));
}

export function resolveTwentyBaseUrl(env: Environment = process.env): string {
  const raw = env.TWENTY_BASE_URL?.trim();
  if (!raw) return DEFAULT_CLOUD_BASE_URL;
  // Strip trailing slash; keep scheme+host[+path] as organizer configured.
  return raw.replace(/\/+$/, "") || DEFAULT_CLOUD_BASE_URL;
}

export interface TwentyAdapterOptions {
  apiKey?: string | null;
  baseUrl?: string | null;
  /**
   * Default object plural name when payload.boardId is omitted
   * (e.g. "people", "companies", or a custom object plural).
   */
  defaultObjectName?: string | null;
  /** Injectable fetch for tests. */
  fetchImpl?: typeof fetch;
  /**
   * When true, push may call Metadata API to ensure a custom object exists
   * for event-native record types. Default true.
   */
  provisionCustomObjects?: boolean;
}

interface TwentyJson {
  data?: unknown;
  error?: string | { message?: string };
  messages?: string[];
  statusCode?: number;
}

function isPlaceholder(token: string | null | undefined): boolean {
  if (!token) return true;
  return PLACEHOLDER_TOKEN.test(token);
}

function splitName(full: string): { firstName: string; lastName: string } {
  const trimmed = full.trim();
  if (!trimmed) return { firstName: "", lastName: "" };
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "" };
  return {
    firstName: parts[0]!,
    lastName: parts.slice(1).join(" "),
  };
}

/**
 * Map a ConferenceOS record onto a Twenty core (or custom) object body.
 * People use name/emails shape; companies use name + optional domain.
 * Custom objects get a flat label + conferenceOs* fields.
 */
export function mapRecordToTwentyBody(
  record: CrmRecordPayload,
  objectName: string,
): Record<string, unknown> {
  const object = objectName.trim().toLowerCase() || "people";
  const fields = record.fields ?? {};

  if (object === "people" || object === "person") {
    const firstFromField =
      typeof fields.first_name === "string" ? fields.first_name : undefined;
    const lastFromField =
      typeof fields.last_name === "string" ? fields.last_name : undefined;
    const { firstName, lastName } = splitName(record.name);
    const body: Record<string, unknown> = {
      name: {
        firstName: firstFromField?.trim() || firstName || record.name,
        lastName: lastFromField?.trim() || lastName || "",
      },
    };
    const email =
      record.email?.trim() ||
      (typeof fields.email === "string" ? fields.email.trim() : "");
    if (email) {
      body.emails = { primaryEmail: email };
    }
    if (typeof fields.job_title === "string" && fields.job_title.trim()) {
      body.jobTitle = fields.job_title.trim();
    }
    // ConferenceOS provenance — only applied when the workspace has matching
    // custom fields; Twenty ignores unknown keys on core objects.
    body.conferenceOsRecordId = record.recordId;
    body.conferenceOsRecordType = record.recordType;
    body.conferenceOsEventId = record.eventId;
    if (typeof fields.organization === "string" && fields.organization.trim()) {
      body.conferenceOsOrganization = fields.organization.trim();
    }
    return body;
  }

  if (object === "companies" || object === "company") {
    const companyName =
      (typeof fields.company === "string" && fields.company.trim()) ||
      record.name;
    const body: Record<string, unknown> = {
      name: companyName,
    };
    const website =
      typeof fields.website === "string" ? fields.website.trim() : "";
    if (website) {
      body.domainName = {
        primaryLinkUrl: website,
        primaryLinkLabel: website.replace(/^https?:\/\//i, ""),
      };
    }
    const email =
      record.email?.trim() ||
      (typeof fields.email === "string" ? fields.email.trim() : "");
    body.conferenceOsRecordId = record.recordId;
    body.conferenceOsRecordType = record.recordType;
    body.conferenceOsEventId = record.eventId;
    if (email) {
      body.conferenceOsContactEmail = email;
    }
    return body;
  }

  // Custom / event-native object: best-effort flat payload.
  const body: Record<string, unknown> = {
    name: record.name,
    conferenceOsRecordId: record.recordId,
    conferenceOsRecordType: record.recordType,
    conferenceOsEventId: record.eventId,
  };
  if (record.email) body.email = record.email;
  for (const [key, raw] of Object.entries(fields)) {
    if (raw === null || raw === undefined) continue;
    if (key in body) continue;
    body[key] = raw;
  }
  return body;
}

function extractId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.id === "string" && obj.id) return obj.id;
  if (typeof obj.id === "number") return String(obj.id);
  // Nested { data: { id } } or { data: { createPerson: { id } } }
  if (obj.data && typeof obj.data === "object") {
    const data = obj.data as Record<string, unknown>;
    if (typeof data.id === "string" && data.id) return data.id;
    for (const value of Object.values(data)) {
      if (value && typeof value === "object") {
        const nested = value as Record<string, unknown>;
        if (typeof nested.id === "string" && nested.id) return nested.id;
      }
    }
  }
  return undefined;
}

function extractIds(payload: unknown, expected: number): Array<string | undefined> {
  if (Array.isArray(payload)) {
    return payload.map((item) => extractId(item));
  }
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.data)) {
      return obj.data.map((item) => extractId(item));
    }
    if (obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)) {
      const data = obj.data as Record<string, unknown>;
      for (const value of Object.values(data)) {
        if (Array.isArray(value)) {
          return value.map((item) => extractId(item));
        }
      }
    }
    const single = extractId(payload);
    if (single) return [single];
  }
  return Array.from({ length: expected }, () => undefined);
}

function errorMessageFromBody(body: TwentyJson | null, fallback: string): string {
  if (!body) return fallback;
  if (typeof body.error === "string" && body.error) return body.error;
  if (
    body.error &&
    typeof body.error === "object" &&
    typeof body.error.message === "string"
  ) {
    return body.error.message;
  }
  if (body.messages?.length) return body.messages.join("; ");
  return fallback;
}

/**
 * Twenty REST adapter. Env-gated on `TWENTY_API_KEY`.
 * Construction and methods never throw for missing credentials.
 */
export class TwentyAdapter implements CrmAdapter {
  readonly provider = "twenty";
  readonly batchLimits: CrmBatchLimits = { ...TWENTY_BATCH_LIMITS };

  private readonly apiKey: string | null;
  private readonly baseUrl: string;
  private readonly defaultObjectName: string;
  private readonly fetchImpl: typeof fetch;
  private readonly provisionCustomObjects: boolean;
  /** Cache object names already verified / provisioned this process. */
  private readonly knownObjects = new Set<string>();

  constructor(options: TwentyAdapterOptions = {}) {
    const fromEnv = process.env.TWENTY_API_KEY?.trim() || null;
    const key =
      options.apiKey === undefined ? fromEnv : options.apiKey?.trim() || null;
    this.apiKey = key && !isPlaceholder(key) ? key : null;

    const base =
      options.baseUrl === undefined
        ? resolveTwentyBaseUrl()
        : (options.baseUrl?.trim().replace(/\/+$/, "") || DEFAULT_CLOUD_BASE_URL);
    this.baseUrl = base;

    this.defaultObjectName =
      (options.defaultObjectName?.trim() || "people").toLowerCase();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.provisionCustomObjects = options.provisionCustomObjects !== false;
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  private notConfigured(action: string): CrmPushResult {
    return {
      success: false,
      skipped: true,
      error: `Twenty is not configured (TWENTY_API_KEY unset); ${action} skipped`,
    };
  }

  private resolveObjectName(record: CrmRecordPayload): string {
    const fromBoard = record.boardId?.trim();
    if (fromBoard) return fromBoard.toLowerCase();
    if (record.recordType === "sponsor") return "companies";
    if (record.recordType === "registration") return "people";
    // Event-native / custom: use record type plural-ish default.
    return this.defaultObjectName || "people";
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<
    | { ok: true; status: number; json: unknown }
    | { ok: false; error: string; status?: number }
  > {
    if (!this.apiKey) {
      return {
        ok: false,
        error: "Twenty is not configured (TWENTY_API_KEY unset)",
      };
    }

    const url = path.startsWith("http")
      ? path
      : `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;

    try {
      const response = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      let json: unknown = null;
      const text = await response.text();
      if (text) {
        try {
          json = JSON.parse(text) as unknown;
        } catch {
          json = { error: text.slice(0, 200) };
        }
      }

      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          error: errorMessageFromBody(
            json as TwentyJson,
            `Twenty API error: HTTP ${response.status}`,
          ),
        };
      }

      return { ok: true, status: response.status, json };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof Error ? error.message : "Twenty request failed",
      };
    }
  }

  /**
   * Ensure a custom object exists via Metadata API when the target is not a
   * built-in (people/companies/opportunities/notes/tasks/…). Best-effort —
   * failures do not block push (Twenty may already have the object or reject
   * unknown fields).
   */
  async ensureObjectMetadata(objectPlural: string): Promise<{
    ok: boolean;
    error?: string;
    created?: boolean;
  }> {
    const name = objectPlural.trim().toLowerCase();
    if (!name) {
      return { ok: false, error: "object name is required" };
    }
    if (this.knownObjects.has(name)) {
      return { ok: true, created: false };
    }

    const builtins = new Set([
      "people",
      "person",
      "companies",
      "company",
      "opportunities",
      "opportunity",
      "notes",
      "note",
      "tasks",
      "task",
      "workspaceMembers",
      "attachments",
    ]);
    if (builtins.has(name)) {
      this.knownObjects.add(name);
      return { ok: true, created: false };
    }

    if (!this.isConfigured()) {
      return {
        ok: false,
        error: "Twenty is not configured (TWENTY_API_KEY unset)",
      };
    }

    // List existing objects
    const listed = await this.request("GET", "/rest/metadata/objects");
    if (listed.ok) {
      const names = collectMetadataObjectNames(listed.json);
      for (const n of names) this.knownObjects.add(n.toLowerCase());
      if (this.knownObjects.has(name)) {
        return { ok: true, created: false };
      }
    }

    if (!this.provisionCustomObjects) {
      return {
        ok: false,
        error: `Twenty object "${name}" not found and provisioning is disabled`,
      };
    }

    const singular = singularizeObjectName(name);
    const labelSingular = titleCaseWords(singular);
    const labelPlural = titleCaseWords(name);

    const created = await this.request("POST", "/rest/metadata/objects", {
      nameSingular: singular,
      namePlural: name,
      labelSingular,
      labelPlural,
      description: `ConferenceOS export target for ${name} (API-provisioned)`,
      icon: "IconBox",
    });

    if (!created.ok) {
      // Race: object may have been created concurrently — treat 409 as ok.
      if (created.status === 409) {
        this.knownObjects.add(name);
        return { ok: true, created: false };
      }
      return { ok: false, error: created.error };
    }

    this.knownObjects.add(name);
    return { ok: true, created: true };
  }

  async push(record: CrmRecordPayload): Promise<CrmPushResult> {
    if (!this.isConfigured()) {
      return this.notConfigured("push");
    }

    const objectName = this.resolveObjectName(record);
    if (!objectName) {
      return {
        success: false,
        error:
          "Twenty object name is required (EventIntegration.config or boardId)",
      };
    }

    // Best-effort metadata provision for non-builtin objects.
    if (this.provisionCustomObjects) {
      await this.ensureObjectMetadata(objectName);
    }

    const body = mapRecordToTwentyBody(record, objectName);
    const result = await this.request("POST", `/rest/${objectName}`, body);
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    const crmRecordId = extractId(result.json);
    if (!crmRecordId) {
      return {
        success: false,
        error: "Twenty create returned no id",
      };
    }
    return { success: true, crmRecordId };
  }

  /**
   * Batch create up to TWENTY_MAX_BATCH_SIZE records in one HTTP call.
   * Falls back to sequential single creates when the batch endpoint is
   * unavailable (404/405) so bulk export stays resumable.
   */
  async pushBatch(records: CrmRecordPayload[]): Promise<CrmPushResult[]> {
    if (!this.isConfigured()) {
      return records.map(() => this.notConfigured("pushBatch"));
    }
    if (records.length === 0) return [];

    if (records.length > TWENTY_MAX_BATCH_SIZE) {
      // Caller should chunk; defend anyway.
      const out: CrmPushResult[] = [];
      for (let i = 0; i < records.length; i += TWENTY_MAX_BATCH_SIZE) {
        const slice = records.slice(i, i + TWENTY_MAX_BATCH_SIZE);
        out.push(...(await this.pushBatch(slice)));
      }
      return out;
    }

    // All records in a batch must target the same object.
    const objectName = this.resolveObjectName(records[0]!);
    const mixed = records.some(
      (r) => this.resolveObjectName(r) !== objectName,
    );
    if (mixed) {
      // Sequential fallback for mixed targets.
      const results: CrmPushResult[] = [];
      for (const record of records) {
        results.push(await this.push(record));
      }
      return results;
    }

    if (this.provisionCustomObjects) {
      await this.ensureObjectMetadata(objectName);
    }

    const bodies = records.map((r) => mapRecordToTwentyBody(r, objectName));
    const batchResult = await this.request(
      "POST",
      `/rest/batch/${objectName}`,
      bodies,
    );

    if (!batchResult.ok) {
      // Fallback: sequential single creates (still one object).
      if (
        batchResult.status === 404 ||
        batchResult.status === 405 ||
        batchResult.status === 501
      ) {
        const results: CrmPushResult[] = [];
        for (const record of records) {
          results.push(await this.push(record));
        }
        return results;
      }
      return records.map(() => ({
        success: false as const,
        error: batchResult.error,
      }));
    }

    const ids = extractIds(batchResult.json, records.length);
    return records.map((record, index) => {
      const crmRecordId = ids[index];
      if (!crmRecordId) {
        // Some Twenty versions return a single envelope; try index into array
        return {
          success: false as const,
          error: "Twenty batch create returned no id for record",
        };
      }
      return { success: true as const, crmRecordId };
    });
  }

  async pull(query: CrmPullQuery): Promise<CrmPullResult> {
    if (!this.isConfigured()) {
      return {
        success: false,
        error: "Twenty is not configured (TWENTY_API_KEY unset)",
      };
    }

    const objectName = (query.boardId?.trim() || this.defaultObjectName).toLowerCase();
    if (!objectName) {
      return { success: false, error: "boardId (object name) is required to pull" };
    }

    const limit = Math.min(Math.max(query.limit ?? 50, 1), TWENTY_MAX_BATCH_SIZE);
    const params = new URLSearchParams();
    params.set("limit", String(limit));
    if (query.cursor) params.set("starting_after", query.cursor);

    const result = await this.request(
      "GET",
      `/rest/${objectName}?${params.toString()}`,
    );
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    const records = normalizePullRecords(result.json);
    const cursor = extractCursor(result.json);
    return { success: true, records, cursor };
  }

  async testConnection(): Promise<CrmConnectionTestResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        error: "Twenty is not configured (TWENTY_API_KEY unset)",
      };
    }

    // Lightweight authenticated read — open people page with limit 1.
    const result = await this.request("GET", "/rest/people?limit=1");
    if (!result.ok) {
      return { ok: false, error: result.error };
    }

    return {
      ok: true,
      detail: `Connected to Twenty at ${this.baseUrl}`,
    };
  }
}

function collectMetadataObjectNames(json: unknown): string[] {
  const names: string[] = [];
  const visit = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    if (typeof obj.namePlural === "string") names.push(obj.namePlural);
    if (typeof obj.nameSingular === "string") names.push(obj.nameSingular);
    if (typeof obj.name === "string") names.push(obj.name);
    for (const value of Object.values(obj)) {
      if (value && typeof value === "object") visit(value);
    }
  };
  visit(json);
  return names;
}

function singularizeObjectName(plural: string): string {
  if (plural.endsWith("ies")) return `${plural.slice(0, -3)}y`;
  if (plural.endsWith("ses") || plural.endsWith("xes") || plural.endsWith("zes")) {
    return plural.slice(0, -2);
  }
  if (plural.endsWith("s") && plural.length > 1) return plural.slice(0, -1);
  return plural;
}

function titleCaseWords(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function normalizePullRecords(json: unknown): CrmPulledRecord[] {
  let items: unknown[] = [];
  if (Array.isArray(json)) {
    items = json;
  } else if (json && typeof json === "object") {
    const obj = json as Record<string, unknown>;
    if (Array.isArray(obj.data)) items = obj.data;
    else if (obj.data && typeof obj.data === "object") {
      const data = obj.data as Record<string, unknown>;
      for (const value of Object.values(data)) {
        if (Array.isArray(value)) {
          items = value;
          break;
        }
      }
    } else if (Array.isArray(obj.people)) items = obj.people;
    else if (Array.isArray(obj.companies)) items = obj.companies;
  }

  return items.map((item, index) => {
    const id = extractId(item) ?? `unknown-${index}`;
    const fields: Record<string, unknown> = {};
    let name = id;
    if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      for (const [k, v] of Object.entries(obj)) {
        if (k === "id") continue;
        fields[k] = v;
      }
      if (typeof obj.name === "string") {
        name = obj.name;
      } else if (obj.name && typeof obj.name === "object") {
        const n = obj.name as { firstName?: string; lastName?: string };
        name = `${n.firstName ?? ""} ${n.lastName ?? ""}`.trim() || id;
      }
    }
    return { crmRecordId: id, name, fields };
  });
}

function extractCursor(json: unknown): string | undefined {
  if (!json || typeof json !== "object") return undefined;
  const obj = json as Record<string, unknown>;
  if (typeof obj.pageInfo === "object" && obj.pageInfo) {
    const page = obj.pageInfo as Record<string, unknown>;
    if (typeof page.endCursor === "string") return page.endCursor;
    if (typeof page.cursor === "string") return page.cursor;
  }
  if (typeof obj.cursor === "string") return obj.cursor;
  if (typeof obj.nextCursor === "string") return obj.nextCursor;
  return undefined;
}

export function createTwentyAdapter(
  options: TwentyAdapterOptions = {},
): TwentyAdapter {
  return new TwentyAdapter(options);
}
