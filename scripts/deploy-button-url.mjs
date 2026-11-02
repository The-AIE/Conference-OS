#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Build the Vercel Deploy Button URL from config/deploy-button.json.
 *
 *   node scripts/deploy-button-url.mjs
 *   node scripts/deploy-button-url.mjs --check
 *   npm run check:deploy-button
 *
 * Keys whose names start with "_" are comments and are not query parameters.
 * An empty integration-ids array is omitted. stores is a JSON array.
 * env is comma-separated. Exit non-zero when the JSON file is missing or
 * malformed. A spec that fails Vercel's contract still prints; the test
 * asserts the contract and fails closed.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./lib/is-main.mjs";

const BASE = "https://vercel.com/new/clone";

const PARAM_ORDER = [
  "repository-url",
  "project-name",
  "repository-name",
  "stores",
  "integration-ids",
  "env",
  "envDescription",
  "envLink",
  "demo-title",
  "demo-description",
  "demo-url",
  "demo-image",
];

export function defaultDeployButtonSpecPath() {
  return resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../config/deploy-button.json"
  );
}

export function defaultRunbookPath() {
  return resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../docs/runbooks/production-setup.md"
  );
}

/**
 * @param {string} filePath
 * @returns {Record<string, unknown>}
 */
export function loadDeployButtonSpec(filePath) {
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      throw new Error(`deploy button spec not found: ${filePath}`);
    }
    throw err;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed;
  } catch {
    throw new Error(`deploy button spec is malformed JSON: ${filePath}`);
  }
}

/**
 * @param {Record<string, unknown>} spec
 * @returns {string}
 */
export function buildDeployButtonUrl(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error("deploy button spec must be a JSON object");
  }
  const keys = Object.keys(spec).filter((key) => !key.startsWith("_"));
  const ordered = [
    ...PARAM_ORDER.filter((key) => keys.includes(key)),
    ...keys.filter((key) => !PARAM_ORDER.includes(key)),
  ];
  const parts = [];
  for (const key of ordered) {
    const value = spec[key];
    if (key === "integration-ids") {
      if (!Array.isArray(value) || value.length === 0) continue;
      parts.push(
        `${encodeURIComponent(key)}=${encodeURIComponent(value.join(","))}`
      );
      continue;
    }
    if (key === "env") {
      const rendered = Array.isArray(value) ? value.join(",") : String(value);
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(rendered)}`);
      continue;
    }
    if (key === "stores") {
      parts.push(
        `${encodeURIComponent(key)}=${encodeURIComponent(JSON.stringify(value))}`
      );
      continue;
    }
    if (value === undefined || value === null) continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return `${BASE}?${parts.join("&")}`;
}

/**
 * The Deploy Button anchor inside the heading's section. A URL that only
 * appears as prose does not count. Returns null when the section is missing
 * or does not contain exactly one clone link.
 *
 * @param {string} markdown
 * @returns {string | null}
 */
export function runbookDeployButtonHref(markdown) {
  const heading = markdown.match(/^#{2,3} Deploy Button\s*$/m);
  if (!heading || heading.index === undefined) return null;
  const after = markdown.slice(heading.index + heading[0].length);
  const nextHeading = after.search(/^#{1,3} /m);
  const section = nextHeading === -1 ? after : after.slice(0, nextHeading);
  const hrefs = [...section.matchAll(/\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)].map(
    (match) => match[1]
  );
  const clones = hrefs.filter((href) =>
    href.startsWith("https://vercel.com/new/clone?")
  );
  if (clones.length !== 1) return null;
  return clones[0];
}

/**
 * @param {string} url
 * @param {string} markdown
 * @returns {{ ok: true, href: string } | { ok: false, message: string }}
 */
export function checkRunbookHref(url, markdown) {
  const href = runbookDeployButtonHref(markdown);
  if (!href) {
    return {
      ok: false,
      message:
        "Deploy Button section has no single https://vercel.com/new/clone anchor href",
    };
  }
  if (href !== url) {
    return {
      ok: false,
      message: "Deploy Button anchor href does not match the generated URL",
    };
  }
  return { ok: true, href };
}

/**
 * Shared by the CLI and the tests. The CLI never takes a path argument:
 * it always reads the committed spec. Tests pass a path to this function
 * so a missing or malformed file still exits non-zero.
 *
 * @param {string} specPath
 * @param {{ check?: boolean, stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream }} [options]
 * @returns {number}
 */
export function executeDeployButtonCli(specPath, options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const check = options.check === true;
  let spec;
  try {
    spec = loadDeployButtonSpec(specPath);
  } catch (err) {
    stderr.write(`${err instanceof Error ? err.message : err}\n`);
    return 1;
  }
  let url;
  try {
    url = buildDeployButtonUrl(spec);
  } catch (err) {
    stderr.write(`${err instanceof Error ? err.message : err}\n`);
    return 1;
  }
  if (!check) {
    stdout.write(`${url}\n`);
    return 0;
  }
  const markdown = readFileSync(defaultRunbookPath(), "utf8");
  const result = checkRunbookHref(url, markdown);
  if (!result.ok) {
    stderr.write(`${result.message}\n`);
    return 1;
  }
  stdout.write("deploy-button: runbook href matches\n");
  return 0;
}

function main() {
  const code = executeDeployButtonCli(defaultDeployButtonSpecPath(), {
    check: process.argv.includes("--check"),
  });
  process.exitCode = code;
}

if (isMainModule(import.meta.url)) {
  main();
}
