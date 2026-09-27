/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
// Vendored verbatim from mrhinkle/allthingsai-org tools/content-sync/errors.mjs @ fb3a3f0.
// Keep in lockstep with that file; conference-os-specific code lives in ../index.ts.
/**
 * errors.mjs — the only error type the content syncs raise on purpose.
 *
 * Mirrors tools/webinars/errors.mjs: a ContentSyncError carries a fixed code
 * and a few short, identifier-shaped details. It never carries upstream text —
 * no response bodies, no upstream messages, no request data and no API key.
 * Everything that reaches stdout, stderr or an HTTP response is built from
 * `code` and `details`, which is what keeps BEEHIIV_API_KEY out of logs.
 */

export class ContentSyncError extends Error {
  /**
   * @param {string} code  fixed UPPER_SNAKE code, listed in docs/content-sync.md
   * @param {Record<string, string | number | boolean | null>} [details]
   */
  constructor(code, details = {}) {
    super(code);
    this.name = "ContentSyncError";
    this.code = code;
    this.details = safeDetails(details);
  }
}

const SAFE_DETAIL_KEYS = new Set(["source", "status", "field", "index", "count", "path", "reason", "limit"]);

function safeDetails(details) {
  const out = {};
  for (const [key, value] of Object.entries(details)) {
    if (!SAFE_DETAIL_KEYS.has(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "boolean" || value === null) out[key] = value;
    else if (typeof value === "string" && /^[A-Za-z0-9_.[\]\-/]{1,80}$/.test(value)) out[key] = value;
  }
  return out;
}

/** Code and details only, for logs and reports. Unknown errors become INTERNAL_ERROR. */
export function describeError(err) {
  if (err instanceof ContentSyncError) return { code: err.code, details: err.details };
  return { code: "INTERNAL_ERROR", details: {} };
}

export function formatDetails(details) {
  return Object.entries(details)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
}
