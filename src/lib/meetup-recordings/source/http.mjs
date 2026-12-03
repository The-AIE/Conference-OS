/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Recordings-sync helper. Callers in ../index.ts own deployment configuration.
/**
 * http.mjs — one fetch with a deadline that actually covers the body.
 *
 * The three sources each had the same bug: the abort timer was cleared in a
 * `finally` attached to the fetch, which runs BEFORE `response.text()`. A
 * server that returns headers promptly and then stalls the body held the run
 * open indefinitely, blocking the remaining sources and the commit.
 *
 * Here one controller covers headers and body, the timer is cleared only once
 * the body is in hand, and an oversized response is rejected from
 * Content-Length where the server declares it rather than only after buffering
 * the whole thing.
 */
import { ContentSyncError } from "./errors.mjs";

/**
 * @param {object} options
 * @param {string} options.source    label used in error details
 * @param {string} options.url
 * @param {(code: string, details?: object) => ContentSyncError} [options.error]
 * @returns {Promise<string>} the response body
 */
export async function fetchText({
  source,
  url,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
  maxResponseBytes = 5 * 1024 * 1024,
  headers = {},
  codes = {},
  method = "GET",
  body,
  signal,
  timeoutCode,
}) {
  const c = {
    unreachable: codes.unreachable ?? "FEED_UNREACHABLE",
    redirected: codes.redirected ?? "FEED_REDIRECTED",
    status: codes.status ?? "FEED_STATUS",
    tooLarge: codes.tooLarge ?? "FEED_TOO_LARGE",
  };
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    let response;
    try {
      const init = { method, redirect: "manual", signal: controller.signal, headers };
      if (body !== undefined) init.body = body;
      response = await fetchImpl(url, init);
    } catch {
      if (timedOut && timeoutCode) throw new ContentSyncError(timeoutCode, { source });
      throw new ContentSyncError(c.unreachable, { source });
    }

    if (response.status >= 300 && response.status < 400) {
      throw new ContentSyncError(c.redirected, { source, status: response.status });
    }
    if (!response.ok) throw new ContentSyncError(c.status, { source, status: response.status });

    // Where the server declares a size, refuse before reading a byte of it.
    const declared = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(declared) && declared > maxResponseBytes) {
      throw new ContentSyncError(c.tooLarge, { source, limit: maxResponseBytes });
    }

    let text;
    try {
      // Still inside the deadline: an abort here rejects rather than hanging.
      text = await response.text();
    } catch {
      if (timedOut && timeoutCode) throw new ContentSyncError(timeoutCode, { source });
      throw new ContentSyncError(c.unreachable, { source });
    }
    if (text.length > maxResponseBytes) throw new ContentSyncError(c.tooLarge, { source, limit: maxResponseBytes });
    return text;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
