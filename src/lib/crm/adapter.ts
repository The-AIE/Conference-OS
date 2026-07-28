/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Generic CRM adapter interface (mirrors the ESP provider pattern in
 * `src/lib/esp/index.ts`). Monday.com and Twenty are first-class; HubSpot
 * and Salesforce plug in later via `getCrmAdapter` without rewriting callers.
 *
 * Secrets stay in environment variables by default (e.g. `MONDAY_API_TOKEN`,
 * `TWENTY_API_KEY`). Never persist tokens to the database — only non-secret
 * board / object mapping belongs in `EventIntegration.config`.
 * Per-event encrypted credential storage for Twenty is Tier C and blocked on
 * an owner decision — see `docs/adr/002-twenty-credential-storage.md`.
 *
 * ## Batching contract (required for bulk export implementers)
 *
 * Bulk sync of thousands of records must not trip provider rate limits.
 * Adapters expose optional `batchLimits` + `pushBatch`:
 *
 * | Provider | maxRequestsPerMinute | maxRecordsPerBatch | Notes |
 * |----------|----------------------|--------------------|-------|
 * | Monday   | null (no throttle)   | 1                  | GraphQL create_item only |
 * | Twenty   | 100                  | 60                 | REST batch + Bearer key  |
 *
 * Pure helpers live in `src/lib/crm/batch.ts` (`chunkForCrmBatch`,
 * `planThrottledBatches`, `createRequestThrottle`). HubSpot/Salesforce
 * adapters should set realistic limits and prefer `pushBatch` when the
 * vendor supports multi-record create.
 *
 * **AGPL boundary:** Twenty is AGPL. Integrate over its REST API only —
 * never bundle, fork, or vendor Twenty source into ConferenceOS.
 */

import {
  MONDAY_BATCH_LIMITS,
  type CrmBatchLimits,
} from "@/lib/crm/batch";

/** Known provider ids. Free-form strings are accepted for forward compatibility. */
export type CrmProviderId =
  | "monday"
  | "twenty"
  | "hubspot"
  | "salesforce"
  | (string & {});

export type { CrmBatchLimits };

/** Direction stored on CrmSync rows. */
export type CrmDirection = "push" | "pull";

/** First-class record types organizers can sync. Extensible. */
export type CrmRecordType =
  | "registration"
  | "sponsor"
  | (string & {});

export type CrmSyncStatus = "SUCCESS" | "FAILED" | "SKIPPED";

export interface CrmRecordPayload {
  eventId: string;
  recordType: CrmRecordType;
  recordId: string;
  /** Item title / primary display name in the CRM. */
  name: string;
  email?: string;
  /** Flat field map; providers map what they support. */
  fields?: Record<string, string | number | boolean | null | undefined>;
  /** Provider-specific board / list / object target (e.g. Monday board id). */
  boardId?: string;
}

export interface CrmPushResult {
  success: boolean;
  crmRecordId?: string;
  error?: string;
  /** True when the provider skipped work (not configured, duplicate, etc.). */
  skipped?: boolean;
}

export interface CrmPullQuery {
  boardId: string;
  limit?: number;
  /** Opaque provider cursor when supported. */
  cursor?: string;
}

export interface CrmPulledRecord {
  crmRecordId: string;
  name: string;
  fields: Record<string, unknown>;
}

export interface CrmPullResult {
  success: boolean;
  records?: CrmPulledRecord[];
  error?: string;
  cursor?: string;
}

export interface CrmConnectionTestResult {
  ok: boolean;
  error?: string;
  /** Non-secret diagnostic (e.g. account name). Never includes tokens. */
  detail?: string;
}

/**
 * Provider abstraction for outbound/inbound CRM sync.
 * Implement this for HubSpot/Salesforce without changing sync callers.
 */
export interface CrmAdapter {
  readonly provider: string;
  /**
   * Optional rate/batch limits for bulk export pacing.
   * When omitted, sync assumes single-record sequential push with no throttle.
   */
  readonly batchLimits?: CrmBatchLimits;
  /** False when required env credentials are missing — never throws. */
  isConfigured(): boolean;
  push(record: CrmRecordPayload): Promise<CrmPushResult>;
  /**
   * Optional multi-record create. When present, bulk sync chunks payloads
   * to `batchLimits.maxRecordsPerBatch` and paces with
   * `batchLimits.maxRequestsPerMinute`. Return one result per input record
   * (same order). Monday does not implement this.
   */
  pushBatch?(records: CrmRecordPayload[]): Promise<CrmPushResult[]>;
  pull(query: CrmPullQuery): Promise<CrmPullResult>;
  testConnection(): Promise<CrmConnectionTestResult>;
}

const MONDAY_API_URL = "https://api.monday.com/v2";
const MONDAY_API_VERSION = "2024-10";

type Environment = Readonly<Record<string, string | undefined>>;

export function isMondayConfigured(env: Environment = process.env): boolean {
  const token = env.MONDAY_API_TOKEN?.trim();
  return Boolean(token && !/(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i.test(token));
}

export interface MondayAdapterOptions {
  apiToken?: string | null;
  /** Default board when the push payload omits boardId. */
  defaultBoardId?: string | null;
  /** Injectable fetch for tests. */
  fetchImpl?: typeof fetch;
}

interface MondayGraphqlResponse<T> {
  data?: T;
  errors?: Array<{ message?: string }>;
  error_message?: string;
  error_code?: string;
}

/**
 * Monday.com GraphQL adapter. Env-gated on `MONDAY_API_TOKEN`.
 * Construction and methods never throw for missing credentials — they
 * degrade to graceful no-ops / failed results so callers stay safe.
 */
export class MondayAdapter implements CrmAdapter {
  readonly provider = "monday";
  /** Monday has no multi-record batch create; sequential push only. */
  readonly batchLimits: CrmBatchLimits = { ...MONDAY_BATCH_LIMITS };
  private readonly apiToken: string | null;
  private readonly defaultBoardId: string | null;
  private readonly fetchImpl: typeof fetch;

  constructor(options: MondayAdapterOptions = {}) {
    const fromEnv = process.env.MONDAY_API_TOKEN?.trim() || null;
    const token = options.apiToken === undefined ? fromEnv : options.apiToken?.trim() || null;
    this.apiToken =
      token && !/(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i.test(token)
        ? token
        : null;
    const board =
      options.defaultBoardId === undefined
        ? process.env.MONDAY_BOARD_ID?.trim() || null
        : options.defaultBoardId?.trim() || null;
    this.defaultBoardId = board;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.apiToken);
  }

  private notConfiguredResult(action: string): CrmPushResult {
    return {
      success: false,
      skipped: true,
      error: `Monday.com is not configured (MONDAY_API_TOKEN unset); ${action} skipped`,
    };
  }

  private async graphql<T>(
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
    if (!this.apiToken) {
      return {
        ok: false,
        error: "Monday.com is not configured (MONDAY_API_TOKEN unset)",
      };
    }

    try {
      const response = await this.fetchImpl(MONDAY_API_URL, {
        method: "POST",
        headers: {
          Authorization: this.apiToken,
          "Content-Type": "application/json",
          "API-Version": MONDAY_API_VERSION,
        },
        body: JSON.stringify({ query, variables }),
      });

      if (!response.ok) {
        let detail = `HTTP ${response.status}`;
        try {
          const body = (await response.json()) as MondayGraphqlResponse<unknown>;
          detail =
            body.error_message ||
            body.errors?.[0]?.message ||
            detail;
        } catch {
          // keep status text
        }
        return { ok: false, error: `Monday.com API error: ${detail}` };
      }

      const body = (await response.json()) as MondayGraphqlResponse<T>;
      if (body.errors?.length) {
        return {
          ok: false,
          error:
            body.errors.map((e) => e.message).filter(Boolean).join("; ") ||
            "Monday.com GraphQL error",
        };
      }
      if (body.error_message) {
        return { ok: false, error: body.error_message };
      }
      if (body.data === undefined || body.data === null) {
        return { ok: false, error: "Monday.com returned empty data" };
      }
      return { ok: true, data: body.data };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "Monday.com request failed",
      };
    }
  }

  /**
   * Build a Monday column_values JSON string from free-form fields.
   * Without a per-board column map we only emit text-friendly values under
   * keys the organizer may have named as column ids (e.g. email, text).
   * Unknown columns are ignored by Monday when invalid — we keep this best-effort.
   */
  private buildColumnValues(
    record: CrmRecordPayload,
  ): string | undefined {
    const values: Record<string, unknown> = {};
    if (record.email) {
      // Common Monday email column shape when the column id is "email"
      values.email = { email: record.email, text: record.email };
    }
    if (record.fields) {
      for (const [key, raw] of Object.entries(record.fields)) {
        if (raw === null || raw === undefined) continue;
        if (key === "email" && typeof raw === "string") {
          values.email = { email: raw, text: raw };
          continue;
        }
        // Prefer plain text/status-friendly string forms
        values[key] = typeof raw === "boolean" || typeof raw === "number"
          ? String(raw)
          : raw;
      }
    }
    if (Object.keys(values).length === 0) return undefined;
    return JSON.stringify(values);
  }

  async push(record: CrmRecordPayload): Promise<CrmPushResult> {
    if (!this.isConfigured()) {
      return this.notConfiguredResult("push");
    }

    const boardId = (record.boardId || this.defaultBoardId || "").trim();
    if (!boardId) {
      return {
        success: false,
        error:
          "Monday.com board id is required (EventIntegration.config.boardId or MONDAY_BOARD_ID)",
      };
    }

    const itemName = record.name?.trim() || `${record.recordType}:${record.recordId}`;
    const columnValues = this.buildColumnValues(record);

    const query = `
      mutation CreateItem($boardId: ID!, $itemName: String!, $columnValues: JSON) {
        create_item(
          board_id: $boardId
          item_name: $itemName
          column_values: $columnValues
        ) {
          id
        }
      }
    `;

    const result = await this.graphql<{ create_item?: { id?: string } }>(
      query,
      {
        boardId,
        itemName,
        columnValues: columnValues ?? null,
      },
    );

    if (!result.ok) {
      return { success: false, error: result.error };
    }

    const crmRecordId = result.data.create_item?.id;
    if (!crmRecordId) {
      return {
        success: false,
        error: "Monday.com create_item returned no id",
      };
    }

    return { success: true, crmRecordId: String(crmRecordId) };
  }

  async pull(query: CrmPullQuery): Promise<CrmPullResult> {
    if (!this.isConfigured()) {
      return {
        success: false,
        error: "Monday.com is not configured (MONDAY_API_TOKEN unset)",
      };
    }

    const boardId = query.boardId?.trim();
    if (!boardId) {
      return { success: false, error: "boardId is required to pull" };
    }

    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);

    const gql = `
      query PullBoardItems($boardId: [ID!], $limit: Int!) {
        boards(ids: $boardId) {
          items_page(limit: $limit) {
            cursor
            items {
              id
              name
              column_values {
                id
                text
                value
              }
            }
          }
        }
      }
    `;

    const result = await this.graphql<{
      boards?: Array<{
        items_page?: {
          cursor?: string | null;
          items?: Array<{
            id: string;
            name: string;
            column_values?: Array<{
              id: string;
              text?: string | null;
              value?: string | null;
            }>;
          }>;
        };
      }>;
    }>(gql, { boardId: [boardId], limit });

    if (!result.ok) {
      return { success: false, error: result.error };
    }

    const page = result.data.boards?.[0]?.items_page;
    const records: CrmPulledRecord[] = (page?.items ?? []).map((item) => {
      const fields: Record<string, unknown> = {};
      for (const col of item.column_values ?? []) {
        fields[col.id] = col.text ?? col.value ?? null;
      }
      return {
        crmRecordId: String(item.id),
        name: item.name,
        fields,
      };
    });

    return {
      success: true,
      records,
      cursor: page?.cursor ?? undefined,
    };
  }

  async testConnection(): Promise<CrmConnectionTestResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        error: "Monday.com is not configured (MONDAY_API_TOKEN unset)",
      };
    }

    const result = await this.graphql<{ me?: { id?: string; name?: string } }>(
      `query { me { id name } }`,
    );

    if (!result.ok) {
      return { ok: false, error: result.error };
    }

    const name = result.data.me?.name;
    return {
      ok: true,
      detail: name ? `Connected as ${name}` : "Connected",
    };
  }
}

/**
 * Resolve a CRM adapter by provider id. Returns null for unknown providers.
 * Missing credentials do not throw — the adapter reports `isConfigured() === false`.
 */
export async function getCrmAdapter(
  provider: string,
  options: { defaultBoardId?: string | null } = {},
): Promise<CrmAdapter | null> {
  const key = provider?.trim().toLowerCase();
  if (!key) return null;

  try {
    switch (key) {
      case "monday":
        return new MondayAdapter({
          defaultBoardId: options.defaultBoardId,
        });
      case "twenty": {
        const { TwentyAdapter } = await import("@/lib/crm/twenty");
        return new TwentyAdapter({
          defaultObjectName: options.defaultBoardId,
        });
      }
      case "hubspot":
        // Placeholder for a future HubSpotAdapter (private app token).
        return null;
      case "salesforce":
        // Placeholder for a future SalesforceAdapter.
        return null;
      default:
        return null;
    }
  } catch (error) {
    const { createLogger } = await import("@/lib/logger");
    createLogger("crm").error(
      `Failed to initialize CRM provider ${provider}`,
      error,
      { code: "ERR_INT_003", provider }
    );
    return null;
  }
}

/** Convenience for Monday specifically. Always returns an instance (may be unconfigured). */
export function createMondayAdapter(
  options: MondayAdapterOptions = {},
): MondayAdapter {
  return new MondayAdapter(options);
}

export {
  createTwentyAdapter,
  isTwentyConfigured,
  TwentyAdapter,
  type TwentyAdapterOptions,
} from "@/lib/crm/twenty";

export {
  chunkForCrmBatch,
  createRequestThrottle,
  minIntervalMsForRateLimit,
  planThrottledBatches,
  MONDAY_BATCH_LIMITS,
  TWENTY_BATCH_LIMITS,
  TWENTY_MAX_BATCH_SIZE,
  TWENTY_MAX_REQUESTS_PER_MINUTE,
} from "@/lib/crm/batch";

