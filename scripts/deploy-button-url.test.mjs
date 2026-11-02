/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Vercel Deploy Button contract (#2445).
 *
 * These assertions decode the printed URL the way Vercel documents it
 * (https://vercel.com/docs/deploy-button/source and
 * https://vercel.com/docs/deploy-button/integrations). Re-encoding the
 * spec and comparing strings is not the check.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildDeployButtonUrl,
  loadDeployButtonSpec,
  runbookDeployButtonHref,
} from "./deploy-button-url.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "scripts/deploy-button-url.mjs");
const SPEC_PATH = join(ROOT, "config/deploy-button.json");
const RUNBOOK_PATH = join(ROOT, "docs/runbooks/production-setup.md");

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
  });
}

/**
 * @param {string} url
 * @param {Record<string, unknown>} spec
 */
function assertVercelContract(url, spec) {
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, "https://vercel.com/new/clone");
  assert.equal(parsed.hash, "");

  const storesRaw = parsed.searchParams.get("stores");
  assert.ok(storesRaw, "stores query parameter missing");
  const stores = JSON.parse(storesRaw);
  assert.ok(Array.isArray(stores), "stores must decode to an array");
  const neon = stores.find(
    (item) => item && item.integrationSlug === "neon"
  );
  assert.ok(neon, "stores has no Neon item");
  assert.equal(neon.type, "integration");
  assert.equal(neon.integrationSlug, "neon");
  assert.equal(typeof neon.productSlug, "string");
  assert.ok(neon.productSlug.length > 0, "Neon productSlug is empty");

  const env = parsed.searchParams.get("env");
  assert.ok(env, "env query parameter missing");
  assert.deepEqual(env.split(","), ["SECRETS_ENCRYPTION_KEY"]);

  const ids = parsed.searchParams.get("integration-ids");
  if (ids !== null) {
    const parts = ids.split(",").filter((part) => part.length > 0);
    assert.ok(parts.length <= 3, "integration-ids allows at most 3");
    for (const part of parts) {
      assert.match(part, /^oac_/);
    }
  }

  for (const key of Object.keys(spec)) {
    if (key.startsWith("_")) {
      assert.equal(parsed.searchParams.get(key), null, key);
      continue;
    }
    if (
      key === "integration-ids" &&
      Array.isArray(spec[key]) &&
      spec[key].length === 0
    ) {
      assert.equal(parsed.searchParams.get(key), null);
      continue;
    }
    assert.equal(parsed.searchParams.getAll(key).length, 1, key);
    if (typeof spec[key] === "string") {
      assert.equal(parsed.searchParams.get(key), spec[key]);
    }
  }
}

function runSpec(specPath) {
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { executeDeployButtonCli } from ${JSON.stringify(CLI)};
       process.exit(executeDeployButtonCli(process.argv[1]));`,
      specPath,
    ],
    { cwd: ROOT, encoding: "utf8" }
  );
}

test("missing spec exits non-zero and prints no clone URL", () => {
  const result = runSpec(join(ROOT, "config/does-not-exist-deploy-button.json"));
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /not found/);
});

test("malformed spec exits non-zero and prints no clone URL", () => {
  const dir = mkdtempSync(join(tmpdir(), "deploy-button-"));
  const file = join(dir, "broken.json");
  try {
    writeFileSync(file, "{ this is not json");
    const result = runSpec(file);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /malformed JSON/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a JSON array is malformed for this spec", () => {
  const dir = mkdtempSync(join(tmpdir(), "deploy-button-"));
  const file = join(dir, "array.json");
  try {
    writeFileSync(file, "[1]");
    const result = runSpec(file);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("importing the module does not print a URL", () => {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", "await import('./scripts/deploy-button-url.mjs')"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
});

test("CLI stdout matches Vercel's stores, env, and integration-ids contract", () => {
  const spec = loadDeployButtonSpec(SPEC_PATH);
  const cli = runCli([]);
  assert.equal(cli.status, 0, cli.stderr);
  const url = cli.stdout.trim();
  assert.equal(url, buildDeployButtonUrl(spec));
  assertVercelContract(url, spec);
});

test("runbook Deploy Button anchor href matches CLI stdout", () => {
  const cli = runCli([]);
  assert.equal(cli.status, 0, cli.stderr);
  const url = cli.stdout.trim();
  const markdown = readFileSync(RUNBOOK_PATH, "utf8");
  const href = runbookDeployButtonHref(markdown);
  assert.ok(
    href,
    "Deploy Button anchor href missing; a missing href is a failure, not a skip"
  );
  assert.equal(href, url);
});

test("href check uses the markdown anchor, not a file-wide occurrence", () => {
  const real = "https://vercel.com/new/clone?repository-url=https%3A%2F%2Fexample.com";
  const linked = "https://vercel.com/new/clone?repository-url=https%3A%2F%2Fwrong.example";
  const markdown = [
    "# Intro",
    "",
    `See ${real} in prose before the section.`,
    "",
    "### Deploy Button",
    "",
    `The generated string ${real} is not the link.`,
    "",
    `[Deploy ConferenceOS to Vercel](${linked})`,
    "",
    "## 10. Next",
    "",
    `[Deploy ConferenceOS to Vercel](${real})`,
  ].join("\n");
  assert.equal(runbookDeployButtonHref(markdown), linked);
});

test("check mode fails when the anchor href differs by one character", () => {
  const spec = loadDeployButtonSpec(SPEC_PATH);
  const url = buildDeployButtonUrl(spec);
  const markdown = `### Deploy Button\n\n[Deploy](${url}x)\n\n## Next\n`;
  assert.notEqual(runbookDeployButtonHref(markdown), url);
});
