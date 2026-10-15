/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * META_CAPI_GATEWAY_HOSTS parsing (#2293), shared by the CSP builder and the
 * bootstrap doctor so they can never disagree about what is valid.
 *
 * Accepts only exact DNS hostnames whose last label starts with a letter, so
 * wildcards, IP literals in any form, schemes, ports and paths are rejected.
 */
const GATEWAY_HOSTNAME_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function parseMetaCapiGatewayHosts(raw: string | undefined): {
  hosts: string[];
  rejected: string[];
} {
  const hosts: string[] = [];
  const rejected: string[] = [];
  for (const entry of (raw ?? "").split(",")) {
    const host = entry.trim().toLowerCase();
    if (!host) continue;
    if (GATEWAY_HOSTNAME_RE.test(host)) {
      if (!hosts.includes(host)) hosts.push(host);
    } else {
      rejected.push(entry.trim());
    }
  }
  return { hosts, rejected };
}
