/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FEATURE_FIELDS = [
  "id",
  "title",
  "summary",
  "subFeatures",
  "entryPoints",
  "harness",
  "success",
  "endState",
  "preconditions",
  "gotchas",
  "mutation",
];
const FEATURE_KEYS = new Set(FEATURE_FIELDS);
const HARNESS_COMMANDS = ["launch", "doctor", "drive", "evidence", "cleanup"];
const ENTRY_KEYS = new Set(["kind", "method", "path", "description", "expect"]);
const EXPECT_KEYS = new Set(["httpStatus", "bodyIncludes", "jsonEquals"]);
const SUCCESS_KEYS = new Set(["httpStatus", "bodyIncludes", "jsonEquals", "ui"]);

/**
 * @param {string} dir
 */
export function validateFeatureMap(dir) {
  /** @type {string[]} */
  const errors = [];
  const indexPath = path.join(dir, "index.json");
  let indexText;
  try {
    indexText = readFileSync(indexPath, "utf8");
  } catch {
    return { ok: false, errors: ["feature-missing"], features: {} };
  }
  let index;
  try {
    index = JSON.parse(indexText);
  } catch {
    return { ok: false, errors: ["malformed-json"], features: {} };
  }
  if (
    !index ||
    typeof index !== "object" ||
    Array.isArray(index) ||
    index.version !== 1 ||
    !Array.isArray(index.features) ||
    Object.keys(index).some((key) => key !== "version" && key !== "features")
  ) {
    return { ok: false, errors: ["malformed-json"], features: {} };
  }

  /** @type {string[]} */
  const listed = [];
  const seen = new Set();
  for (const id of index.features) {
    if (typeof id !== "string" || !ID_RE.test(id)) {
      errors.push("malformed-json");
      continue;
    }
    if (seen.has(id)) errors.push("feature-duplicate");
    seen.add(id);
    listed.push(id);
  }

  let names;
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return { ok: false, errors: ["feature-missing"], features: {} };
  }
  const featureFiles = names.filter((name) => name !== "index.json");
  const fileIds = new Set(
    featureFiles.map((name) => name.slice(0, -".json".length)),
  );
  for (const id of seen) {
    if (!fileIds.has(id)) errors.push("feature-missing");
  }
  for (const id of fileIds) {
    if (!seen.has(id)) errors.push("feature-extra");
  }

  /** @type {Record<string, object>} */
  const features = {};
  /** @type {string[]} */
  const internalIds = [];
  for (const fileName of featureFiles) {
    const fileId = fileName.slice(0, -".json".length);
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(path.join(dir, fileName), "utf8"));
    } catch {
      errors.push("malformed-json");
      continue;
    }
    const shape = validateFeatureShape(parsed, fileId);
    errors.push(...shape);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.id === "string") {
      internalIds.push(parsed.id);
    }
    if (shape.length === 0) features[parsed.id] = parsed;
  }
  const counts = new Map();
  for (const id of internalIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const count of counts.values()) {
    if (count > 1) errors.push("feature-duplicate");
  }

  const unique = [...new Set(errors)];
  return {
    ok: unique.length === 0,
    errors: unique,
    features,
    order: listed,
  };
}

/**
 * @param {unknown} feature
 * @param {string} fileId
 * @returns {string[]}
 */
function validateFeatureShape(feature, fileId) {
  if (!feature || typeof feature !== "object" || Array.isArray(feature)) {
    return ["malformed-json"];
  }
  const record = /** @type {Record<string, unknown>} */ (feature);
  if (Object.keys(record).some((key) => !FEATURE_KEYS.has(key))) return ["malformed-json"];
  for (const field of FEATURE_FIELDS) {
    if (record[field] == null) return ["malformed-json"];
  }
  /** @type {string[]} */
  const errors = [];
  if (record.id !== fileId || typeof record.id !== "string" || !ID_RE.test(record.id)) {
    errors.push("feature-duplicate");
  }
  if (typeof record.title !== "string" || !record.title.trim()) errors.push("malformed-json");
  if (typeof record.summary !== "string" || !record.summary.trim()) errors.push("malformed-json");
  if (!nonEmptyStrings(record.subFeatures)) errors.push("malformed-json");
  if (!nonEmptyStrings(record.preconditions)) errors.push("malformed-json");
  if (!nonEmptyStrings(record.gotchas)) errors.push("malformed-json");
  if (typeof record.endState !== "string" || !record.endState.trim()) errors.push("malformed-json");
  if (record.mutation !== "read-only" && record.mutation !== "destructive") {
    errors.push("malformed-json");
  }
  const entryPoints = Array.isArray(record.entryPoints) ? record.entryPoints : null;
  if (!entryPoints || entryPoints.length === 0) {
    errors.push("malformed-json");
  } else {
    for (const entry of entryPoints) errors.push(...validateEntryPoint(entry));
  }
  errors.push(...validateHarness(record.harness, String(record.id ?? "")));
  errors.push(...validateSuccess(record.success, entryPoints ?? []));
  return [...new Set(errors)];
}

/**
 * @param {unknown} entry
 * @returns {string[]}
 */
function validateEntryPoint(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return ["malformed-json"];
  const point = /** @type {Record<string, unknown>} */ (entry);
  /** @type {string[]} */
  const errors = [];
  if (Object.keys(point).some((key) => !ENTRY_KEYS.has(key))) errors.push("malformed-json");
  if (point.kind !== "ui" && point.kind !== "http") errors.push("malformed-json");
  if (point.method !== "GET" && point.method !== "HEAD") errors.push("malformed-json");
  if (typeof point.path !== "string" || !point.path.startsWith("/")) errors.push("malformed-json");
  if (typeof point.description !== "string" || !point.description.trim()) errors.push("malformed-json");
  if (!point.expect || typeof point.expect !== "object" || Array.isArray(point.expect)) {
    errors.push("malformed-json");
    return errors;
  }
  const expect = /** @type {Record<string, unknown>} */ (point.expect);
  if (Object.keys(expect).some((key) => !EXPECT_KEYS.has(key))) errors.push("malformed-json");
  if (!Number.isInteger(expect.httpStatus)) errors.push("malformed-json");
  if (expect.bodyIncludes != null && !nonEmptyStrings(expect.bodyIncludes)) errors.push("malformed-json");
  if (expect.jsonEquals != null && !plainObject(expect.jsonEquals)) errors.push("malformed-json");
  if (point.kind === "ui" && !nonEmptyStrings(expect.bodyIncludes)) errors.push("malformed-json");
  return errors;
}

/**
 * @param {unknown} harness
 * @param {string} id
 * @returns {string[]}
 */
function validateHarness(harness, id) {
  if (!harness || typeof harness !== "object" || Array.isArray(harness)) return ["malformed-json"];
  const record = /** @type {Record<string, unknown>} */ (harness);
  /** @type {string[]} */
  const errors = [];
  if (Object.keys(record).some((key) => !HARNESS_COMMANDS.includes(key))) errors.push("malformed-json");
  for (const command of HARNESS_COMMANDS) {
    const value = record[command];
    if (typeof value !== "string" || !value.includes(`node verification/cli.mjs ${command}`)) {
      errors.push("malformed-json");
      continue;
    }
    if (command === "drive" && !value.includes(`node verification/cli.mjs drive ${id}`)) {
      errors.push("malformed-json");
    }
  }
  return errors;
}

/**
 * @param {unknown} success
 * @param {unknown[]} entryPoints
 * @returns {string[]}
 */
function validateSuccess(success, entryPoints) {
  if (!success || typeof success !== "object" || Array.isArray(success)) return ["malformed-json"];
  const record = /** @type {Record<string, unknown>} */ (success);
  /** @type {string[]} */
  const errors = [];
  const keys = Object.keys(record);
  if (keys.length === 0 || keys.some((key) => !SUCCESS_KEYS.has(key))) errors.push("malformed-json");
  if (!Number.isInteger(record.httpStatus)) errors.push("malformed-json");
  const points = entryPoints.filter((entry) => entry && typeof entry === "object");
  for (const entry of points) {
    const expect = /** @type {Record<string, unknown>} */ (entry).expect;
    if (!expect || typeof expect !== "object") continue;
    if (/** @type {Record<string, unknown>} */ (expect).httpStatus !== record.httpStatus) {
      errors.push("malformed-json");
    }
  }
  const includeLists = points
    .map((entry) => /** @type {Record<string, unknown>} */ (/** @type {Record<string, unknown>} */ (entry).expect ?? {}).bodyIncludes)
    .filter((list) => list != null);
  if (includeLists.length === 0) {
    if (record.bodyIncludes != null) errors.push("malformed-json");
  } else if (includeLists.some((list) => canonical(list) !== canonical(includeLists[0])) || canonical(record.bodyIncludes) !== canonical(includeLists[0])) {
    errors.push("malformed-json");
  }
  const jsonLists = points
    .map((entry) => /** @type {Record<string, unknown>} */ (/** @type {Record<string, unknown>} */ (entry).expect ?? {}).jsonEquals)
    .filter((value) => value != null);
  if (jsonLists.length === 0) {
    if (record.jsonEquals != null) errors.push("malformed-json");
  } else if (jsonLists.some((value) => canonical(value) !== canonical(jsonLists[0])) || canonical(record.jsonEquals) !== canonical(jsonLists[0])) {
    errors.push("malformed-json");
  }
  const wantsUi = points.some((entry) => /** @type {Record<string, unknown>} */ (entry).kind === "ui");
  if (wantsUi) {
    if (typeof record.ui !== "string" || !record.ui.trim()) errors.push("malformed-json");
  } else if (record.ui != null) {
    errors.push("malformed-json");
  }
  return errors;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function canonical(value) {
  return JSON.stringify(sortValue(value));
}

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function sortValue(value) {
  if (Array.isArray(value)) return value.map((entry) => sortValue(entry));
  if (!value || typeof value !== "object") return value;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = sortValue(/** @type {Record<string, unknown>} */ (value)[key]);
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function nonEmptyStrings(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === "string" && entry.trim())
  );
}
