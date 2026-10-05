/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Vendored verbatim from mrhinkle/allthingsai-org tools/content-sync/http.d.mts @ fb3a3f0.
// Keep in lockstep with that file; conference-os-specific code lives in ../index.ts.
export function fetchText(options: {
  source: string;
  url: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  headers?: Record<string, string>;
  codes?: { unreachable?: string; redirected?: string; status?: string; tooLarge?: string };
  method?: string;
  body?: string;
  signal?: AbortSignal;
}): Promise<string>;
