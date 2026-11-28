/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Share META_CAPI_GATEWAY_HOSTS validation between the CSP builder and bootstrap doctor. Accept
 * exact DNS hostnames whose final label begins with a letter, rejecting wildcards, IP literals,
 * schemes, ports, and paths.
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
