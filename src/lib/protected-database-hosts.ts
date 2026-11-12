/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
 *   - installs with `pinBranch: null` (today: conference-os-demo) are NOT
 *     in THIS isolation-derived set. Note this is not the migrate-deploy
 *     apply decision: the migrate-deploy policy unions this set with every
 *     install's production fingerprint and so ALSO refuses demo at
 *     Vercel-build time (#1420, Option A). See
 *     scripts/migrate-deploy-policy.mjs resolveBuildApplyRefusedHosts.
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
 * Percent-decode, lowercase, strip one trailing dot, strip IPv6 brackets.
 * No IDNA — the proven-safe allowlist must see this pre-IDNA form (#1483).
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
 * Normalize a connection-string host for equality and denylist checks.
 *
 * Percent-decode, lowercase, strip one trailing dot, strip surrounding
 * IPv6 brackets, then apply IDNA (`domainToASCII`) so a homoglyph of a
 * production endpoint compares equal to the ASCII fingerprint (#1483).
 * Returns `null` when percent-decoding throws or IDNA yields empty —
 * callers must treat that as "cannot prove equal / cannot prove safe"
 * (fail closed). Empty or missing input returns `""`.
 *
 * IPv6 literals (a `:` after bracket stripping) skip IDNA:
 * `domainToASCII("::1")` is empty, and loopback must remain allowed.
 *
 * IDNA belongs only on the denylist / equality path, where it makes the
 * guard stricter. {@link isProvenSafeDatabaseHost} must not treat an
 * IDNA-derived form as proven-safe.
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

const NEON_ENDPOINT_FINGERPRINT_PATTERN = /^ep-[a-z0-9]+(?:-[a-z0-9]+)*$/;

function declaresProductionEnvironment(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): boolean {
  return (
    env.VERCEL_ENV === "production" ||
    env.NEXT_PUBLIC_APP_ENV === "production"
  );
}

/**
 * Operator-declared non-production Neon endpoints (#31).
 *
 * NONPRODUCTION_DATABASE_HOSTS lets any deployment mark its own staging or
 * development Neon endpoints as proven-safe, so destructive tooling (the
 * seed, purge and reset scripts) accepts them without SEED_FORCE=1. Every
 * other non-local host stays refused. The variable can only ADD to the
 * proven-safe set, and it never overrides protection:
 *
 *   - entries must be bare Neon endpoint fingerprints (`ep-...`); anything
 *     else (a hostname, URL, wildcard, or connection string) is ignored, so
 *     the hardened fingerprint matcher in isProvenSafeDatabaseHost stays the
 *     only way a remote host becomes proven-safe;
 *   - an entry that overlaps a protected or production host, in either
 *     direction, is ignored, so the two lists stay disjoint (the denylist is
 *     also checked first by isProductionDatabaseHost);
 *   - the variable is ignored entirely when the environment declares itself
 *     production (VERCEL_ENV or NEXT_PUBLIC_APP_ENV is "production", the
 *     same rule src/lib/rate-limit.ts and the secrets key guard use).
 *
 * Mirrors scripts/protected-database-hosts.mjs.
 */
export function resolveNonproductionDatabaseHostFingerprints(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string[] {
  if (declaresProductionEnvironment(env)) return [];
  const raw = env.NONPRODUCTION_DATABASE_HOSTS;
  if (raw == null || !String(raw).trim()) return [];
  const protectedMarkers = [
    ...resolveProtectedDatabaseHosts(env),
    ...ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
  ]
    .map((marker) => String(marker).trim().toLowerCase())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of String(raw).split(",")) {
    const fingerprint = entry.trim().toLowerCase();
    if (!NEON_ENDPOINT_FINGERPRINT_PATTERN.test(fingerprint)) continue;
    const overlapsProtected = protectedMarkers.some(
      (marker) => marker.includes(fingerprint) || fingerprint.includes(marker),
    );
    if (overlapsProtected || seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    out.push(fingerprint);
  }
  return out;
}

/**
 * The proven-safe Neon fingerprints for this environment: the committed
 * allowlist plus any operator-declared NONPRODUCTION_DATABASE_HOSTS (#31).
 */
export function resolveSafeDatabaseHostFingerprints(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string[] {
  const out = [...SAFE_DATABASE_HOST_FINGERPRINTS];
  const seen = new Set(out.map((marker) => String(marker).toLowerCase()));
  for (const fingerprint of resolveNonproductionDatabaseHostFingerprints(env)) {
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    out.push(fingerprint);
  }
  return out;
}

export type ProvenSafeDatabaseHostOptions = {
  /**
   * When true, a needle that equals a safe fingerprint is proven-safe.
   * Only for values that arrived from a Neon selector field
   * (`options=endpoint=` / `options=project=`). Authority and driver
   * hosts must not set this — a single-label DNS name equal to a
   * fingerprint is not a Neon-controlled FQDN (#1483).
   */
  allowBareEndpointId?: boolean;
};

/**
 * True when `host` is loopback or a documented preview/nonprod Neon
 * fingerprint. Hostnames must be
 * `{fingerprint}[-pooler].{c-N.}?{region}.{aws|azure|gcp}.neon.tech`
 * — the fingerprint label sits directly beneath the Neon cloud zone
 * (optional compute id `c-N`, then region + cloud), not at arbitrary
 * depth under `*.neon.tech`.
 *
 * The `needle === fingerprint` equality branch is opt-in via
 * `allowBareEndpointId` and is only for values that arrived from a
 * Neon selector field (`options=endpoint=` / `options=project=`).
 * Callers must thread that provenance; authority hostnames and
 * driver hosts must not set it. A single-label DNS name equal to a
 * fingerprint is not a Neon-controlled FQDN (#1483).
 *
 * IDNA must not manufacture an allowlist match: if the pre-IDNA
 * shaped host is not already its ASCII form, the host is not
 * proven-safe. IPv6 literals skip that check (`domainToASCII("::1")`
 * is empty; loopback must remain allowed).
 *
 * Substring matching is intentionally not used here: an allowlist that
 * merely `includes(fingerprint)` would treat
 * `ep-<id>-anything.us-east-1.aws.neon.tech` as proven-safe (#1470 4b),
 * and a leftmost-label-only check would treat
 * `ep-<id>.attacker.example.neon.tech` as proven-safe (#1470 round 3).
 * (`matchesProtectedDatabaseHost` keeps `includes` — there substring
 * matching is the fail-closed direction.)
 */
export function isProvenSafeDatabaseHost(
  host: string | null | undefined,
  safeFingerprints: readonly string[] = resolveSafeDatabaseHostFingerprints(),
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
