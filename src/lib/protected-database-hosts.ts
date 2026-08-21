/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Canonical resolver for protected database hosts (application/TypeScript side).
 *
 * A "protected" host is one that a NON-production environment must never point
 * at. The default list is derived from config/install-database-map.json — the
 * single source of truth:
 *
 *   - the canonical install (`slug === "canonical"`) is always included
 *   - every other install with a non-empty `pinBranch` is included
 *     (those have a controlled production-migrate path; build-time apply
 *     must refuse them)
 *   - installs with `pinBranch: null` (today: conference-os-demo) are
 *     NOT protected. Demo production still applies at Vercel-build time
 *     when additive drift is pending (#1365 / #1405).
 *
 * The DATABASE_URL env guard (src/lib/database-url.ts, #1470) does not
 * use this migrate-deploy set as its default. It treats EVERY install's
 * `neon.production.endpointFingerprint` as production — including
 * `pinBranch: null` — and fails closed on any host that cannot be proven
 * non-production (loopback or a documented preview/nonprod fingerprint),
 * unless the caller opts into build-isolation mode.
 *
 * The value used is `neon.production.endpointFingerprint`. The guard is
 * offline: it never resolves Neon project ids over the network.
 *
 * PROTECTED_DATABASE_HOSTS, when set, is UNIONed with that derived set.
 * It may only add hosts — never replace — so omitting ATA from the var must
 * not unprotect it (#1405 round-3 residual A).
 *
 * Mirrors scripts/protected-database-hosts.mjs; both read the same map and
 * must produce the identical default set.
 */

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
 * Resolve the protected host list for this environment.
 *
 * PROTECTED_DATABASE_HOSTS, when set, is UNIONed with the derived
 * canonical+pinBranch set. It may only add hosts — never replace — so
 * omitting ATA from the var cannot unprotect it (#1405 round-3 residual A).
 * Blank entries are ignored; a value of only separators falls back to
 * defaults rather than silently protecting nothing.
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
 * Normalize a connection-string host for equality and allowlist checks.
 *
 * Percent-decode, lowercase, strip one trailing dot, strip surrounding
 * IPv6 brackets. Returns `null` when percent-decoding throws — callers
 * must treat that as "cannot prove equal / cannot prove safe" (fail
 * closed). Empty or missing input returns `""`.
 *
 * Stated limit (#1483 — not fixed here): this does not run IDNA /
 * `domainToASCII`. A full-width homoglyph of a production endpoint
 * therefore does not equal the ASCII fingerprint. Strict mode still
 * refuses that name as an unknown host; build-isolation mode does
 * not — `isProductionDatabaseHost(fullwidth, { requireProvenSafe: false })`
 * is `false` where the ASCII form is `true`. That is not a live
 * bypass: Node's `dns.lookup` does no IDNA, so the homoglyph fails
 * `ENOTFOUND` rather than resolving to production.
 */
export function normalizeDatabaseHost(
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
 * Documented preview / nonprod Neon fingerprints that the env guard may
 * treat as proven-safe (#1470 fail-closed allowlist).
 *
 * Source: docs/DEPLOYMENT.md (conference-os-nonprod and
 * conference-os-demo-staging). Not an allowlist of production hosts.
 */
const DOCUMENTED_SAFE_NEON_FINGERPRINTS: readonly string[] = Object.freeze([
  "ep-little-sound-avxpucoh",
  "ep-autumn-pine-aw2vw5gd",
]);

/**
 * Every install's production endpoint fingerprint, including
 * `pinBranch: null` demo production (#1470). Distinct from
 * {@link deriveProtectedDatabaseHosts}, which still omits demo so
 * migrate-deploy can apply there (#1365).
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

/**
 * True when `host` is loopback or a documented preview/nonprod Neon
 * fingerprint. Bare endpoint ids (Neon `options=endpoint=` /
 * `options=project=`) must equal a fingerprint. Hostnames must be
 * `{fingerprint}[-pooler].{c-N.}?{region}.{aws|azure|gcp}.neon.tech`
 * — the fingerprint label sits directly beneath the Neon cloud zone
 * (optional compute id `c-N`, then region + cloud), not at arbitrary
 * depth under `*.neon.tech`.
 *
 * Substring matching is intentionally not used here: an allowlist that
 * merely `includes(fingerprint)` would treat
 * `ep-<id>-anything.us-east-1.aws.neon.tech` as proven-safe (#1470 4b),
 * and a leftmost-label-only check would treat
 * `ep-<id>.attacker.example.neon.tech` as proven-safe (#1470 round 3).
 * (`matchesProtectedDatabaseHost` keeps `includes` — there substring
 * matching is the fail-closed direction.)
 *
 * Stated limit (#1483 — not fixed here): the `needle === fingerprint`
 * branch exists so Neon selector values (`options=endpoint=` /
 * `options=project=`) are recognised as a bare endpoint or project id.
 * Authority hostnames go through this same function, so a single-label
 * DNS host equal to a safe fingerprint is also accepted:
 * `isProvenSafeDatabaseHost("ep-little-sound-avxpucoh")` is `true`,
 * and `postgresql://u:p@ep-little-sound-avxpucoh/app` is therefore not
 * refused in strict mode. That name is not a Neon-controlled FQDN; it
 * can resolve via `/etc/hosts` or a DNS search domain. #1483's fix is
 * to make the bare-id branch opt-in for selector-sourced values only.
 */
export function isProvenSafeDatabaseHost(
  host: string | null | undefined,
  safeFingerprints: readonly string[] = SAFE_DATABASE_HOST_FINGERPRINTS,
): boolean {
  if (!host) return false;
  const needle = normalizeDatabaseHost(host);
  if (needle === null || !needle) return false;
  if (isLocalDatabaseHost(needle)) return true;
  for (const marker of safeFingerprints) {
    if (!marker) continue;
    const fingerprint = String(marker).toLowerCase();
    if (needle === fingerprint) return true;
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
