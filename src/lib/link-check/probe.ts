/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Reject private hosts and unsafe schemes through normalizeOptionalHttpUrl before probing outbound
 * links. Prefer HEAD and fall back to GET when HEAD is rejected.
 */

import {
  HttpUrlValidationError,
  normalizeOptionalHttpUrl,
} from '@/lib/url-validation';
import { configuredPublicOrigin } from '@/lib/speaker-share';
import type { LinkProbeResult } from './types';

export const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_PROBE_MAX_REDIRECTS = 5;

export type ProbeHttpUrlOptions = {
  timeoutMs?: number;
  maxRedirects?: number;
  /** Injected fetch for tests. */
  fetchImpl?: typeof fetch;
  now?: () => number;
};

const OK_STATUSES = new Set([
  200, 201, 202, 203, 204, 206, 301, 302, 303, 307, 308,
]);

/** Statuses that mean "try GET instead of treating HEAD as failure". */
const HEAD_FALLBACK_STATUSES = new Set([
  405, 501, 403, 400, 404,
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Probe a single public HTTP(S) URL. Returns structured result; never throws
 * for network failures (callers decide soft vs hard).
 */
export async function probeHttpUrl(
  rawUrl: string,
  options: ProbeHttpUrlOptions = {}
): Promise<LinkProbeResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_PROBE_MAX_REDIRECTS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const started = now();

  let normalized: string;
  try {
    const n = normalizeOptionalHttpUrl(rawUrl, { label: 'URL' });
    if (!n) {
      return {
        url: rawUrl,
        ok: false,
        status: null,
        finalUrl: null,
        error: 'Empty URL',
        method: null,
        durationMs: now() - started,
      };
    }
    normalized = n;
  } catch (error) {
    return {
      url: rawUrl,
      ok: false,
      status: null,
      finalUrl: null,
      error:
        error instanceof HttpUrlValidationError
          ? error.message
          : 'Invalid URL',
      method: null,
      durationMs: now() - started,
    };
  }

  const head = await requestOnce(fetchImpl, normalized, 'HEAD', timeoutMs, maxRedirects);
  if (head.ok) {
    return { ...head, url: normalized, durationMs: now() - started };
  }

  // Some CDNs/WAFs reject HEAD; try GET once when HEAD was inconclusive.
  if (
    head.status !== null &&
    HEAD_FALLBACK_STATUSES.has(head.status)
  ) {
    const get = await requestOnce(fetchImpl, normalized, 'GET', timeoutMs, maxRedirects);
    return { ...get, url: normalized, durationMs: now() - started };
  }

  // Network error on HEAD — one GET retry after a short pause.
  if (head.status === null && head.error) {
    await sleep(150);
    const get = await requestOnce(fetchImpl, normalized, 'GET', timeoutMs, maxRedirects);
    return { ...get, url: normalized, durationMs: now() - started };
  }

  return { ...head, url: normalized, durationMs: now() - started };
}

async function requestOnce(
  fetchImpl: typeof fetch,
  url: string,
  method: 'HEAD' | 'GET',
  timeoutMs: number,
  maxRedirects: number
): Promise<Omit<LinkProbeResult, 'url' | 'durationMs'>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const origin = configuredPublicOrigin(process.env.NEXT_PUBLIC_APP_URL);
    const res = await fetchImpl(url, {
      method,
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        // Identify ourselves; some hosts block empty UA.
        'User-Agent': `ConferenceOS-LinkCheck/1.0${origin ? ` (+${origin})` : ''}`,
        Accept: '*/*',
      },
    });

    // fetch follows redirects; we cannot count them portably, but reject
    // pathological redirect storms via maxRedirects is best-effort only.
    void maxRedirects;

    const status = res.status;
    const ok = OK_STATUSES.has(status) || (status >= 200 && status < 400);
    return {
      ok,
      status,
      finalUrl: res.url || url,
      error: ok ? null : `HTTP ${status}`,
      method,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.name === 'AbortError'
          ? `Timed out after ${timeoutMs}ms`
          : error.message
        : 'Network error';
    return {
      ok: false,
      status: null,
      finalUrl: null,
      error: message,
      method,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether on-save live HEAD checks should run. Disabled in unit tests and
 * when LIVE_URL_CHECK_ON_SAVE=false so CI and offline saves stay format-only.
 */
function isLiveUrlCheckOnSaveEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.LIVE_URL_CHECK_ON_SAVE === 'false') return false;
  if (env.LIVE_URL_CHECK_ON_SAVE === 'true') return true;
  // Vitest sets NODE_ENV=test; never hit the public internet from unit tests.
  if (env.NODE_ENV === 'test' || env.VITEST === 'true') return false;
  return true;
}

/**
 * On-save optional live check: hard-fail only on clear dead links (404/410).
 * Timeouts and network blips are soft (allow save) so organizers are not
 * blocked by flaky third parties.
 */
export async function liveCheckHttpUrlOnSave(
  rawUrl: string | null | undefined,
  options: ProbeHttpUrlOptions & {
    label?: string;
    /** Force enable/disable regardless of env (tests). */
    enabled?: boolean;
  } = {}
): Promise<{ ok: true; url: string | null } | { ok: false; error: string }> {
  if (rawUrl === null || rawUrl === undefined) return { ok: true, url: null };
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: true, url: null };
  }

  const label = options.label ?? 'URL';
  let normalized: string;
  try {
    const n = normalizeOptionalHttpUrl(rawUrl, { label });
    if (!n) return { ok: true, url: null };
    normalized = n;
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof HttpUrlValidationError
          ? error.message
          : `${label} must be a valid HTTP(S) address.`,
    };
  }

  const enabled =
    options.enabled ?? isLiveUrlCheckOnSaveEnabled();
  if (!enabled) {
    return { ok: true, url: normalized };
  }

  const result = await probeHttpUrl(normalized, {
    ...options,
    timeoutMs: options.timeoutMs ?? 2_500,
  });

  if (result.ok) return { ok: true, url: normalized };

  if (result.status === 404 || result.status === 410) {
    return {
      ok: false,
      error: `${label} returned HTTP ${result.status} — check the link before saving.`,
    };
  }

  // Soft allow for timeouts / 5xx / WAF noise.
  return { ok: true, url: normalized };
}
