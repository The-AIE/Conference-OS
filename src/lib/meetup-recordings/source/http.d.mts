/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Recordings-sync helper. Callers in ../index.ts own deployment configuration.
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
