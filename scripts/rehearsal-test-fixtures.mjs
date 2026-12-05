/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Shared builders for the Neon rehearsal and production-migrate suites.
 * Behavioral cases stay in the test files. This module only holds fixtures
 * those cases were repeating: the install map, JSON responses, temp dirs,
 * leak checks, and the branch or endpoint page envelope.
 */

import { resolveOperatorIdentifiers } from "./lib/operator-identifiers.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * @param {string | URL} here import.meta.url of the caller, or a file URL.
 */
export function readInstallMap(here) {
  return resolveOperatorIdentifiers(JSON.parse(readFileSync(new URL("../config/install-database-map.json", here), "utf8")));
}

/**
 * @param {unknown} body
 * @param {number} [status]
 */
export function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

/**
 * @param {string} prefix
 */
export function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    path(...parts) {
      return join(dir, ...parts);
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * @param {unknown} text
 * @param {readonly string[]} secrets
 * @param {string} [label]
 */
export function assertNoLeak(text, secrets, label = "") {
  const value = String(text);
  for (const secret of secrets) {
    if (secret !== "") assert.equal(value.includes(secret), false, label);
  }
  assert.equal(/postgres(?:ql)?:\/\//i.test(value), false, label);
  assert.equal(/Bearer\s+\S+/.test(value), false, label);
}

/**
 * Neon list-branches envelope the rehearsal clients already expect.
 * @param {unknown[]} branches
 * @param {string | null} [next]
 */
export function okBranchPage(branches, next = null) {
  return { status: 200, body: { branches, pagination: { next } } };
}

/**
 * @param {unknown[]} endpoints
 * @param {string | null | undefined} [next] omit unless the case sets pagination
 */
export function okEndpointPage(endpoints, next = undefined) {
  /** @type {{ endpoints: unknown[], pagination?: { next: string | null } }} */
  const body = { endpoints };
  if (next !== undefined) body.pagination = { next };
  return { status: 200, body };
}

/**
 * Injected client handlers for one branch page and one endpoint page.
 * @param {unknown[]} branches
 * @param {unknown[]} [endpoints]
 * @param {string | null} [next]
 */
export function staticInventory(branches, endpoints = [], next = null) {
  return {
    listBranches() {
      return okBranchPage(branches, next);
    },
    listEndpoints() {
      return okEndpointPage(endpoints);
    },
  };
}
