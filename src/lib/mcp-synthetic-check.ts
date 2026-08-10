/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Authenticated synthetic probe for POST /api/mcp (#1265).
 *
 * POSTs JSON-RPC `tools/list` with a dedicated cos_… service key so a total
 * MCP outage (auth, rate-limit fail-closed regressions, empty tool registry)
 * surfaces within minutes via the Inngest cron wrapper.
 *
 * Env-gated: when MCP_SYNTHETIC_CHECK_API_KEY is unset the check is a clean
 * no-op (same posture as Sentry without SENTRY_DSN). Never logs the key.
 */

import { configuredPublicOrigin } from "@/lib/speaker-share";

/** Env var holding the cos_… service credential. Absent → skip. */
export const MCP_SYNTHETIC_CHECK_API_KEY_ENV = "MCP_SYNTHETIC_CHECK_API_KEY";

/**
 * JSON-RPC request `id` for the probe. The response must echo this exact value
 * (request/response correlation). validateJsonRpc rejects falsy id (including 0).
 */
export const MCP_SYNTHETIC_CHECK_REQUEST_ID = "mcp-synthetic-check";

/**
 * Network timeout for the probe. Matches other first-party outbound fetch
 * call sites (Twilio, Slack, Discord: 10_000 ms).
 */
export const MCP_SYNTHETIC_CHECK_TIMEOUT_MS = 10_000;

/**
 * Env slice needed by the probe. Intentionally does **not** reuse
 * `resolvePublicAppOrigin` from public-app-url — that helper prefers
 * `VERCEL_PROJECT_PRODUCTION_URL` (SEO/canonical), which would make a Preview
 * cron self-check Production. See `resolveMcpSyntheticCheckOrigin`.
 */
export type McpSyntheticCheckEnv = {
  MCP_SYNTHETIC_CHECK_API_KEY?: string;
  NEXT_PUBLIC_APP_URL?: string;
  VERCEL_URL?: string;
  VERCEL_PROJECT_PRODUCTION_URL?: string;
  VERCEL_ENV?: string;
  NODE_ENV?: string;
};

function hostOrUrlToOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return configuredPublicOrigin(
    trimmed.startsWith("http://") || trimmed.startsWith("https://")
      ? trimmed
      : `https://${trimmed}`
  );
}

/**
 * Origin for this deployment's self-check POST.
 *
 * Prefers `VERCEL_URL` (the **current** deployment host on Vercel, including
 * Preview) so each project/deploy checks itself. Only if `VERCEL_URL` is
 * absent (local dev, non-Vercel) fall back to `NEXT_PUBLIC_APP_URL`, then
 * `VERCEL_PROJECT_PRODUCTION_URL`, then localhost.
 *
 * Do not use `resolvePublicAppOrigin` here — it deliberately prefers the
 * project's production host for sitemap/robots/canonical URLs.
 */
export function resolveMcpSyntheticCheckOrigin(
  env: McpSyntheticCheckEnv = process.env as McpSyntheticCheckEnv
): string {
  const fromCurrentDeployment = hostOrUrlToOrigin(env.VERCEL_URL);
  if (fromCurrentDeployment) return fromCurrentDeployment;

  const fromAppUrl = configuredPublicOrigin(env.NEXT_PUBLIC_APP_URL);
  if (fromAppUrl) return fromAppUrl;

  const fromProjectProduction = hostOrUrlToOrigin(
    env.VERCEL_PROJECT_PRODUCTION_URL
  );
  if (fromProjectProduction) return fromProjectProduction;

  // Local / incomplete env: never invent a remote production host for a probe.
  return "http://localhost:3000";
}

export type McpSyntheticCheckSkipped = {
  ok: true;
  skipped: true;
  reason: "not_configured";
};

export type McpSyntheticCheckSuccess = {
  ok: true;
  skipped?: false;
  toolCount: number;
  latencyMs: number;
};

export type McpSyntheticCheckResult =
  | McpSyntheticCheckSkipped
  | McpSyntheticCheckSuccess;

export type RunMcpSyntheticCheckOptions = {
  /** Override process.env (unit tests). */
  env?: McpSyntheticCheckEnv;
  /** Override global fetch (unit tests). */
  fetchImpl?: typeof fetch;
  /** Clock override for latencyMs (unit tests). */
  now?: () => number;
  /** Override AbortSignal.timeout budget (unit tests). */
  timeoutMs?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Run one authenticated tools/list probe against this deployment's /api/mcp.
 *
 * - Unset MCP_SYNTHETIC_CHECK_API_KEY → returns skipped result (no fetch, no throw).
 * - Non-200, malformed body, JSON-RPC error, empty tools[], or network failure → throws.
 * - Success → { ok: true, toolCount, latencyMs } (no secrets, no PII).
 */
export async function runMcpSyntheticCheck(
  options: RunMcpSyntheticCheckOptions = {}
): Promise<McpSyntheticCheckResult> {
  const env = options.env ?? (process.env as McpSyntheticCheckEnv);
  const apiKey = env.MCP_SYNTHETIC_CHECK_API_KEY?.trim() ?? "";
  if (!apiKey) {
    return { ok: true, skipped: true, reason: "not_configured" };
  }

  const baseUrl = resolveMcpSyntheticCheckOrigin(env);
  const url = `${baseUrl.replace(/\/$/, "")}/api/mcp`;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? MCP_SYNTHETIC_CHECK_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const started = now();

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: MCP_SYNTHETIC_CHECK_REQUEST_ID,
        method: "tools/list",
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "MCP synthetic check fetch failed";
    throw new Error(`MCP synthetic check network failure: ${message}`, {
      cause: error,
    });
  }

  const latencyMs = Math.max(0, now() - started);

  // Exactly 200 — not Response.ok (which is true for the entire 2xx range).
  if (response.status !== 200) {
    throw new Error(
      `MCP synthetic check HTTP ${response.status} from ${url} (${latencyMs}ms)`
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new Error(
      `MCP synthetic check returned non-JSON body (${latencyMs}ms)`,
      { cause: error }
    );
  }

  if (
    !isRecord(body) ||
    body.jsonrpc !== "2.0" ||
    body.id !== MCP_SYNTHETIC_CHECK_REQUEST_ID
  ) {
    throw new Error(
      `MCP synthetic check malformed JSON-RPC response (${latencyMs}ms)`
    );
  }

  if ("error" in body && body.error != null) {
    const err = body.error;
    const errMessage =
      isRecord(err) && typeof err.message === "string"
        ? err.message
        : "unknown JSON-RPC error";
    const errCode =
      isRecord(err) && typeof err.code === "number" ? err.code : undefined;
    throw new Error(
      `MCP synthetic check JSON-RPC error${errCode !== undefined ? ` ${errCode}` : ""}: ${errMessage} (${latencyMs}ms)`
    );
  }

  const result = body.result;
  if (!isRecord(result) || !Array.isArray(result.tools)) {
    throw new Error(
      `MCP synthetic check missing result.tools array (${latencyMs}ms)`
    );
  }

  const toolCount = result.tools.length;
  if (toolCount === 0) {
    throw new Error(
      `MCP synthetic check empty tools list (${latencyMs}ms)`
    );
  }

  return { ok: true, toolCount, latencyMs };
}
