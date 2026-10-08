/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Scrub secret-shaped text before it can reach stdout, stderr, or evidence.
 * The kit never prints connection strings, tokens, or key material.
 */

const URL_WITH_SCHEME = /[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi;
const SECRET_KEY = /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]+/g;
const BEARER = /\bBearer\s+\S+/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const PEM_PRIVATE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const SENSITIVE_ASSIGNMENT =
  /\b([A-Za-z0-9_.-]*(?:secret|token|password|private[_-]?key|api[_-]?key|database[_-]?url|authorization|cookie)[A-Za-z0-9_.-]*)\s*[=:]\s*(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi;
const SENSITIVE_KEY =
  /secret|token|password|private[_-]?key|api[_-]?key|database[_-]?url|authorization|cookie/i;

/**
 * @param {string} key
 * @returns {boolean}
 */
export function isSensitiveKey(key) {
  return SENSITIVE_KEY.test(key);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function redact(value) {
  let text = String(value ?? "");
  text = text.replace(PEM_PRIVATE, "[redacted-private-key]");
  text = text.replace(URL_WITH_SCHEME, (match) => {
    try {
      const url = new URL(match);
      const loopback =
        url.hostname === "127.0.0.1" ||
        url.hostname === "localhost" ||
        url.hostname === "::1";
      if (loopback && !url.username && !url.password) return match;
    } catch {
      // Unparseable URLs are secret-shaped until proven otherwise.
    }
    return "[redacted-url]";
  });
  text = text.replace(SECRET_KEY, "[redacted-key]");
  text = text.replace(BEARER, "Bearer [redacted]");
  text = text.replace(JWT, "[redacted-jwt]");
  text = text.replace(SENSITIVE_ASSIGNMENT, (_match, key) => `${key}=[redacted]`);
  return text;
}

/**
 * @param {unknown} value
 * @returns {unknown}
 */
export function sanitizeData(value) {
  if (Array.isArray(value)) return value.map((entry) => sanitizeData(entry));
  if (!value || typeof value !== "object") {
    return typeof value === "string" ? redact(value) : value;
  }
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of Object.keys(value)) {
    if (isSensitiveKey(key)) continue;
    out[key] = sanitizeData(/** @type {Record<string, unknown>} */ (value)[key]);
  }
  return out;
}

/**
 * Stable key order so `--json` output can be compared byte for byte.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function stableStringify(value) {
  return `${JSON.stringify(sortValue(sanitizeData(value)), null, 2)}\n`;
}

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function sortValue(value) {
  if (Array.isArray(value)) return value.map((entry) => sortValue(entry));
  if (!value || typeof value !== "object") return value;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = sortValue(/** @type {Record<string, unknown>} */ (value)[key]);
  }
  return out;
}
