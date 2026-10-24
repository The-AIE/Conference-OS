#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Resolve the install → database map without committing live infrastructure ids.
 *
 * Order:
 *   1. INSTALL_DATABASE_MAP_JSON — the JSON document itself (Vercel / CI).
 *   2. INSTALL_DATABASE_MAP_PATH — path to an uncommitted file.
 *   3. config/install-database-map.json — gitignored local file, if present.
 *   4. config/install-database-map.example.json — fictional sample.
 *
 * A set JSON or PATH that is missing or unparseable is an error. It does not
 * fall through to the example: "cannot parse" must not become "use the sample".
 *
 * In a deployment guard context the example is also an error. That context is
 * VERCEL=1, or VERCEL_ENV of production or preview, even when a unit runner
 * variable is set. CI counts only when VERCEL_ENV is absent and the unit
 * runner is not running. A test-runner variable never overrides VERCEL_ENV.
 * Local `npm run dev` is not a deployment context: the example warns and is
 * returned. Callers that decide "is this host production?" must treat a
 * refusal string as failure, never as "not production".
 *
 * Real maps must not set `_example: true` and must not use ids that start with
 * `example-`, `ep-example-`, or `org-example`.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const INSTALL_DATABASE_MAP_JSON_ENV = "INSTALL_DATABASE_MAP_JSON";
export const INSTALL_DATABASE_MAP_PATH_ENV = "INSTALL_DATABASE_MAP_PATH";

export const EXAMPLE_INSTALL_MAP_REFUSAL =
  "Install database map is the fictional example, so this process cannot tell a production database from any other host. Set INSTALL_DATABASE_MAP_JSON to the real JSON document, or INSTALL_DATABASE_MAP_PATH to an uncommitted file, on every Vercel project and in CI, before this build. Refusing to continue.";

/**
 * `node scripts/…` has a file URL. Vitest evaluates this module for client
 * tests with a non-file import.meta.url, and fileURLToPath throws. Those
 * tests run with the repo as cwd.
 *
 * @param {string} relativeFromScripts
 * @returns {string}
 */
function resolveRepoFile(relativeFromScripts) {
  const url = new URL(relativeFromScripts, import.meta.url);
  if (url.protocol === "file:") return fileURLToPath(url);
  return path.join(process.cwd(), relativeFromScripts.replace(/^\.\.\//, ""));
}

export const EXAMPLE_INSTALL_DATABASE_MAP_PATH = resolveRepoFile(
  "../config/install-database-map.example.json",
);
export const LOCAL_INSTALL_DATABASE_MAP_PATH = resolveRepoFile(
  "../config/install-database-map.json",
);

const cache = new Map();

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isTruthyEnv(value) {
  if (value == null) return false;
  const text = String(value).trim().toLowerCase();
  return text === "1" || text === "true" || text === "yes";
}

/**
 * Vitest sets VITEST. The node:test child sets NODE_TEST_CONTEXT and is
 * started with --test-isolation. The quality job runs both under CI=true.
 * Those runners may load the example map so host checks can be evaluated.
 * A forged NODE_TEST_CONTEXT on any other process does not count: the
 * execArgv marker is present only in the test child, and an explicit env
 * object (not process.env) never inherits it.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {boolean}
 */
function isUnitTestRunner(env) {
  // Vitest sets VITEST and NODE_ENV=test together. A CI build that merely
  // carries VITEST=1 (NODE_ENV=production or unset) is not a unit runner.
  if (isTruthyEnv(env.VITEST)) return String(env.NODE_ENV ?? "").trim() === "test";
  if (env !== process.env) return false;
  const ctx = String(env.NODE_TEST_CONTEXT ?? "");
  if (ctx !== "child" && ctx !== "child-v8") return false;
  return process.execArgv.some((arg) =>
    String(arg).startsWith("--test-isolation"),
  );
}

/**
 * A Vercel build, a production/preview deployment, or CI outside a unit
 * runner. VERCEL=1 and VERCEL_ENV of production or preview are evaluated
 * before any test-runner check: Vitest or node:test must not opt a real
 * deploy out. Test-runner and CI relaxations apply only when VERCEL_ENV
 * is absent.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function isDeploymentGuardContext(env = process.env) {
  if (isTruthyEnv(env.VERCEL) && String(env.VERCEL).trim() === "1") return true;
  const vercelEnv = String(env.VERCEL_ENV ?? "").trim().toLowerCase();
  if (vercelEnv === "production" || vercelEnv === "preview") return true;
  if (isUnitTestRunner(env)) return false;
  if (isTruthyEnv(env.CI)) return true;
  return false;
}

/**
 * @param {unknown} map
 * @param {string} [source]
 * @returns {boolean}
 */
export function isExampleInstallDatabaseMap(map, source = "") {
  if (source === "example-file") return true;
  if (!map || typeof map !== "object" || Array.isArray(map)) return false;
  if (map._example === true) return true;
  if (/^org-example(?:-|$)/i.test(String(map.neonOrgId ?? "").trim())) {
    return true;
  }
  const installs = map.installs;
  if (!installs || typeof installs !== "object") return false;
  for (const [key, entry] of Object.entries(installs)) {
    if (/^example-/i.test(key)) return true;
    if (/^example-/i.test(String(entry?.vercelProject ?? "").trim())) {
      return true;
    }
    const scopes = [entry?.neon?.production, entry?.neon?.preview];
    for (const scope of scopes) {
      if (!scope || typeof scope !== "object") continue;
      if (/^example-/i.test(String(scope.projectId ?? "").trim())) return true;
      if (/^ep-example(?:-|$)/i.test(String(scope.endpointFingerprint ?? "").trim())) {
        return true;
      }
    }
  }
  return false;
}

/**
 * @param {string} raw
 * @param {string} label
 * @returns {{ ok: true, map: object, example: boolean, source: string } | { ok: false, map: null, example: false, source: string, error: string }}
 */
function parseMap(raw, source, label) {
  let map;
  try {
    map = JSON.parse(raw);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      map: null,
      example: false,
      source,
      error: `Install database map from ${label} is not valid JSON (${detail}). Refusing to treat an unparseable map as an empty denylist.`,
    };
  }
  if (!map || typeof map !== "object" || Array.isArray(map)) {
    return {
      ok: false,
      map: null,
      example: false,
      source,
      error: `Install database map from ${label} is not a JSON object. Refusing to treat it as an empty denylist.`,
    };
  }
  if (!map.installs || typeof map.installs !== "object" || Array.isArray(map.installs) || Object.keys(map.installs).length === 0) {
    return {
      ok: false,
      map: null,
      example: false,
      source,
      error: `Install database map from ${label} is missing an installs object. Refusing to protect nothing.`,
    };
  }
  for (const [installId, entry] of Object.entries(map.installs)) {
    const fingerprint = entry?.neon?.production?.endpointFingerprint;
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      typeof fingerprint !== "string" ||
      !fingerprint.trim()
    ) {
      return {
        ok: false,
        map: null,
        example: false,
        source,
        error: `Install database map from ${label}: install "${installId}" has no neon.production.endpointFingerprint. Refusing a map that cannot protect that install's production database.`,
      };
    }
  }
  return {
    ok: true,
    map,
    example: isExampleInstallDatabaseMap(map, source),
    source,
  };
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 */
function loadUncached(env) {
  const json = env[INSTALL_DATABASE_MAP_JSON_ENV];
  if (json != null && String(json).trim()) {
    return parseMap(String(json), "env-json", INSTALL_DATABASE_MAP_JSON_ENV);
  }

  const configuredPath = env[INSTALL_DATABASE_MAP_PATH_ENV];
  if (configuredPath != null && String(configuredPath).trim()) {
    const filePath = String(configuredPath).trim();
    let raw;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        map: null,
        example: false,
        source: "env-path",
        error: `INSTALL_DATABASE_MAP_PATH (${filePath}) could not be read (${detail}). Refusing to fall through to the example map.`,
      };
    }
    return parseMap(raw, "env-path", `INSTALL_DATABASE_MAP_PATH (${filePath})`);
  }

  if (existsSync(LOCAL_INSTALL_DATABASE_MAP_PATH)) {
    let raw;
    try {
      raw = readFileSync(LOCAL_INSTALL_DATABASE_MAP_PATH, "utf8");
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        map: null,
        example: false,
        source: "local-file",
        error: `config/install-database-map.json could not be read (${detail}). Refusing to fall through to the example map.`,
      };
    }
    return parseMap(raw, "local-file", "config/install-database-map.json");
  }

  let raw;
  try {
    raw = readFileSync(EXAMPLE_INSTALL_DATABASE_MAP_PATH, "utf8");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      map: null,
      example: false,
      source: "example-file",
      error: `Example install database map is missing (${detail}). Refusing to continue with an empty denylist.`,
    };
  }
  return parseMap(raw, "example-file", "config/install-database-map.example.json");
}

/**
 * @param {{ env?: NodeJS.ProcessEnv | Record<string, string | undefined>, fresh?: boolean }} [options]
 */
export function loadInstallDatabaseMap(options = {}) {
  const env = options.env ?? process.env;
  const key = JSON.stringify({
    json: env[INSTALL_DATABASE_MAP_JSON_ENV] ?? null,
    path: env[INSTALL_DATABASE_MAP_PATH_ENV] ?? null,
    local: existsSync(LOCAL_INSTALL_DATABASE_MAP_PATH),
  });
  const cacheKey = `${key}|${isDeploymentGuardContext(env) ? "deploy" : "local"}`;
  if (!options.fresh && cache.has(cacheKey)) return cache.get(cacheKey);
  const loaded = loadUncached(env);
  // A deployment (Vercel or CI outside a unit runner) must never run on the
  // fictional example map: refuse here so no caller can read it as protection.
  const value =
    loaded.ok && loaded.example && isDeploymentGuardContext(env)
      ? {
          ok: false,
          map: null,
          example: false,
          source: loaded.source,
          error: EXAMPLE_INSTALL_MAP_REFUSAL,
        }
      : loaded;
  cache.set(cacheKey, value);
  return value;
}

let warned = false;

/**
 * One stderr warning when a non-deployment process is on the example map.
 * Deployment contexts must refuse instead of warning.
 *
 * @param {{ example?: boolean, ok?: boolean }} loaded
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 */
export function warnIfExampleInstallMap(loaded, env = process.env) {
  if (warned || !loaded?.ok || !loaded.example) return;
  if (isDeploymentGuardContext(env) || isUnitTestRunner(env)) return;
  warned = true;
  console.warn(
    "[install-database-map] Using the fictional example install map. " +
      "Set INSTALL_DATABASE_MAP_JSON or INSTALL_DATABASE_MAP_PATH before a " +
      "production or preview build. This sample does not name a live database.",
  );
}
