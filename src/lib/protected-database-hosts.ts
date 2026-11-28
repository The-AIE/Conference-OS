/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Derive protected production database hosts offline from config/install-database-map.json: always
 * include the canonical install and installs with a production pinBranch, then union
 * operator-supplied hosts without allowing them to replace defaults. Build-apply policy separately
 * refuses every production fingerprint, including demo, while the runtime DATABASE_URL guard fails
 * closed unless a host is proven loopback or documented non-production; keep the TypeScript and
 * script implementations identical.
 */

import { domainToASCII } from "node:url";

import installDatabaseMap from "../../config/install-database-map.json";

type InstallEntry = {
  slug?: string;
  pinBranch?: string | null;
  neon?: {
    production?: {
      projectId?: string;
      projectName?: string;
      branch?: string;
      endpointFingerprint?: string;
    };
    preview?: {
      projectId?: string;
      projectName?: string;
      branch?: string;
      previewBranchPrefix?: string;
      endpointFingerprint?: string;
    };
  };
};

export type InstallDatabaseMap = {
  installs?: Record<string, InstallEntry>;
};

function hasControlledApplyPath(entry: InstallEntry | undefined): boolean {
  const pin = entry?.pinBranch;
  return pin != null && String(pin).trim() !== "";
}

function canonicalInstallEntry(
  map: InstallDatabaseMap,
): [string, InstallEntry] | null {
  const installs = map?.installs;
  if (!installs || typeof installs !== "object") return null;
  const entries = Object.entries(installs);
  return (
    entries.find(([, entry]) => entry?.slug === "canonical") ??
    entries.find(([key]) => key === "conference-os-vercel") ??
    null
  );
}

/**
 * Canonical production fingerprint. Independent of union order so a new
 * pinBranch install cannot reorder PRODUCTION_DATABASE_HOST_MARKER.
 */
export function canonicalProductionEndpointFingerprint(
  map: InstallDatabaseMap,
): string {
  const canonical = canonicalInstallEntry(map);
  const marker = String(
    canonical?.[1]?.neon?.production?.endpointFingerprint ?? "",
  ).trim();
  if (!canonical || !marker) {
    throw new Error(
      "config/install-database-map.json missing canonical neon.production.endpointFingerprint",
    );
  }
  return marker;
}

/**
 * Derive the default protected-host list from an install map.
 *
 * Canonical first; then every other pinBranch install's production
 * fingerprint. Case-insensitive duplicates are skipped. A pinBranch
 * install with a missing fingerprint fails closed.
 */
export function deriveProtectedDatabaseHosts(map: InstallDatabaseMap): string[] {
  const installs = map?.installs;
  if (!installs || typeof installs !== "object") {
    throw new Error("config/install-database-map.json missing installs");
  }

  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: unknown, label: string) => {
    const marker = raw == null ? "" : String(raw).trim();
    if (!marker) {
      throw new Error(`config/install-database-map.json missing ${label}`);
    }
    const key = marker.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(marker);
  };

  const canonical = canonicalInstallEntry(map);
  if (!canonical) {
    throw new Error(
      "config/install-database-map.json missing canonical install",
    );
  }
  add(
    canonical[1]?.neon?.production?.endpointFingerprint,
    `${canonical[0]}.neon.production.endpointFingerprint`,
  );

  for (const [key, entry] of Object.entries(installs)) {
    if (key === canonical[0]) continue;
    if (!hasControlledApplyPath(entry)) continue;
    add(
      entry?.neon?.production?.endpointFingerprint,
      `${key}.neon.production.endpointFingerprint (pinBranch install)`,
    );
  }

  if (out.length === 0) {
    throw new Error("derived protected-host set is empty");
  }
  return out;
}

/** Default protected hosts derived from the committed install map. */
export const DEFAULT_PROTECTED_DATABASE_HOSTS: readonly string[] = Object.freeze(
  deriveProtectedDatabaseHosts(installDatabaseMap),
);

/**
 * Primary protected host. Taken from the canonical install's fingerprint
 * — not from derived[0] — so appending a pinBranch install cannot reorder
 * the back-compat single-marker value.
 */
export const PRODUCTION_DATABASE_HOST_MARKER: string =
  canonicalProductionEndpointFingerprint(installDatabaseMap);

/**
 * Resolve protected hosts by trimming nonblank PROTECTED_DATABASE_HOSTS entries and unioning them
 * with derived defaults. De-duplicate case-insensitively while preserving each first spelling; this
 * function does not validate hostname syntax. Empty or separator-only input retains every default.
 */
export function resolveProtectedDatabaseHosts(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string[] {
  const defaults = [...DEFAULT_PROTECTED_DATABASE_HOSTS];
  const raw = env.PROTECTED_DATABASE_HOSTS;
  if (raw == null || !String(raw).trim()) {
    return defaults;
  }
  const parsed = String(raw)
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (parsed.length === 0) {
    return defaults;
  }
  const seen = new Set(defaults.map((host) => String(host).toLowerCase()));
  const union = [...defaults];
  for (const host of parsed) {
    const key = host.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    union.push(host);
  }
  return union;
}

/**
 * True when `host` matches any protected marker (substring, case-insensitive —
 * matching the historical single-marker behaviour).
 */
export function matchesProtectedDatabaseHost(
  host: string | null | undefined,
  hosts: readonly string[] = resolveProtectedDatabaseHosts(),
): boolean {
  if (!host) return false;
  const needle = String(host).toLowerCase();
  return hosts.some(
    (marker) => marker && needle.includes(String(marker).toLowerCase()),
  );
}

/**
 * Shape a host by percent-decoding, lowercasing, removing one trailing dot, and stripping IPv6
 * brackets. Do not apply IDNA on this proven-safe allowlist path.
 */
function shapeDatabaseHost(
  host: string | null | undefined,
): string | null {
  if (host == null) return "";
  let value = String(host).trim();
  if (!value) return "";
  try {
    value = decodeURIComponent(value);
  } catch {
    return null;
  }
  value = value.toLowerCase();
  if (value.endsWith(".")) {
    value = value.slice(0, -1);
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    value = value.slice(1, -1);
  }
  return value;
}

/**
 * Normalize hosts for equality and denylist checks by shaping them and applying IDNA to non-IPv6
 * names so Unicode homographs compare with ASCII production fingerprints. Return null on invalid
 * decoding or IDNA and require callers to fail closed; keep IDNA-derived forms out of the
 * proven-safe allowlist path.
 */
export function normalizeDatabaseHost(
  host: string | null | undefined,
): string | null {
  const value = shapeDatabaseHost(host);
  if (value === null) return null;
  if (!value) return "";
  // IPv6 literals: domainToASCII("::1") is empty.
  if (value.includes(":")) {
    return value;
  }
  const ascii = domainToASCII(value);
  if (!ascii) return null;
  return ascii;
}

/**
 * Loopback / local-only hosts that may be treated as proven non-production.
 * Mirrors scripts/protected-database-hosts.mjs isLocalDatabaseHost.
 * Recognises both `::1` and `[::1]` (WHATWG hostname form).
 */
export function isLocalDatabaseHost(hostname: string): boolean {
  const host = normalizeDatabaseHost(hostname);
  if (host === null || !host) return false;
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0"
  ) {
    return true;
  }
  return host.endsWith(".localhost");
}

/**
 * Allow only the documented preview and non-production Neon endpoint fingerprints as proven-safe.
 * These values come from docs/DEPLOYMENT.md and never include production hosts.
 */
const DOCUMENTED_SAFE_NEON_FINGERPRINTS: readonly string[] = Object.freeze([
  "ep-little-sound-avxpucoh",
  "ep-autumn-pine-aw2vw5gd",
]);

/**
 * Derive every install's production endpoint fingerprint, including demo installs without a
 * pinBranch, for runtime production detection. This set is intentionally broader than the
 * build-isolation set used by deriveProtectedDatabaseHosts.
 */
export function deriveAllProductionEndpointFingerprints(
  map: InstallDatabaseMap,
): string[] {
  const installs = map?.installs;
  if (!installs || typeof installs !== "object") {
    throw new Error("config/install-database-map.json missing installs");
  }

  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: unknown, label: string) => {
    const marker = raw == null ? "" : String(raw).trim();
    if (!marker) {
      throw new Error(`config/install-database-map.json missing ${label}`);
    }
    const key = marker.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(marker);
  };

  const canonical = canonicalInstallEntry(map);
  if (!canonical) {
    throw new Error(
      "config/install-database-map.json missing canonical install",
    );
  }
  add(
    canonical[1]?.neon?.production?.endpointFingerprint,
    `${canonical[0]}.neon.production.endpointFingerprint`,
  );

  for (const [key, entry] of Object.entries(installs)) {
    if (key === canonical[0]) continue;
    add(
      entry?.neon?.production?.endpointFingerprint,
      `${key}.neon.production.endpointFingerprint`,
    );
  }

  if (out.length === 0) {
    throw new Error("derived production-fingerprint set is empty");
  }
  return out;
}

/**
 * Proven-safe Neon fingerprints: documented preview/nonprod hosts, unioned
 * with any `neon.preview.endpointFingerprint` present in the install map.
 */
export function deriveSafeDatabaseHostFingerprints(
  map: InstallDatabaseMap,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: unknown) => {
    const marker = raw == null ? "" : String(raw).trim();
    if (!marker) return;
    const key = marker.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(marker);
  };

  for (const fingerprint of DOCUMENTED_SAFE_NEON_FINGERPRINTS) {
    add(fingerprint);
  }

  const installs = map?.installs;
  if (installs && typeof installs === "object") {
    for (const entry of Object.values(installs)) {
      add(entry?.neon?.preview?.endpointFingerprint);
    }
  }
  return out;
}

/** Production fingerprints for the env guard, including pinBranch: null. */
export const ALL_PRODUCTION_ENDPOINT_FINGERPRINTS: readonly string[] =
  Object.freeze(deriveAllProductionEndpointFingerprints(installDatabaseMap));

/** Narrow allowlist of proven-non-production Neon fingerprints. */
export const SAFE_DATABASE_HOST_FINGERPRINTS: readonly string[] = Object.freeze(
  deriveSafeDatabaseHostFingerprints(installDatabaseMap),
);

export type ProvenSafeDatabaseHostOptions = {
  /**
   * Allow equality with a bare safe endpoint fingerprint only when the value came from a Neon
   * endpoint or project selector. Authority and driver hosts must never opt in because an identical
   * single-label DNS name is not proven Neon-controlled.
   */
  allowBareEndpointId?: boolean;
};

/**
 * Prove a database host safe only when it is loopback or exactly matches a documented
 * non-production Neon hostname shape, with the fingerprint directly beneath the expected compute,
 * region, cloud, and neon.tech labels. Bare fingerprint equality requires selector provenance,
 * Unicode forms cannot gain safety through IDNA, and substring or arbitrary-depth matches are
 * forbidden; denylist matching may remain broader because false positives fail closed.
 */
export function isProvenSafeDatabaseHost(
  host: string | null | undefined,
  safeFingerprints: readonly string[] = SAFE_DATABASE_HOST_FINGERPRINTS,
  options: ProvenSafeDatabaseHostOptions = {},
): boolean {
  const allowBareEndpointId = options?.allowBareEndpointId === true;

  if (!host) return false;
  const needle = shapeDatabaseHost(host);
  if (needle === null || !needle) return false;
  // IDNA belongs on the denylist path only. If it would change the
  // host, this is not a genuinely-ASCII allowlist hit (fail closed).
  if (!needle.includes(":")) {
    const ascii = domainToASCII(needle);
    if (!ascii || ascii !== needle) return false;
  }
  if (isLocalDatabaseHost(needle)) return true;
  for (const marker of safeFingerprints) {
    if (!marker) continue;
    const fingerprint = String(marker).toLowerCase();
    if (allowBareEndpointId && needle === fingerprint) return true;
    if (!needle.endsWith(".neon.tech")) continue;
    const labels = needle.split(".");
    const firstLabel = labels[0] ?? "";
    if (firstLabel !== fingerprint && firstLabel !== `${fingerprint}-pooler`) {
      continue;
    }
    const rest = labels.slice(1).join(".");
    if (
      /^(?:c-\d+\.)?[a-z0-9-]+\.(aws|azure|gcp)\.neon\.tech$/.test(rest)
    ) {
      return true;
    }
  }
  return false;
}
