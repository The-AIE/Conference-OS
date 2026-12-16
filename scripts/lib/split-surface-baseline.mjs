/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { openSync, readSync, closeSync, constants } from "node:fs";
import path from "node:path";

// This PR-controlled local regression check provides no independent tamper
// resistance. Its helper, pins, fixtures and assertions can all change in a PR.
const NOTICE = "PR-controlled local regression check; no independent tamper resistance";
const SHA = /^[0-9a-f]{40}$/;
const LIMIT = 32 * 1024 * 1024;
const OBJECT_LIMIT = 4 * 1024 * 1024;
const COUNT_LIMIT = 4096;
const bases = new Map();
const fail = (code) => { throw new Error(`SPLIT_BASE_${code}: ${NOTICE}`); };

function assertRelativePath(name) {
  if (typeof name !== "string" || !name || name.length > 4096 || path.isAbsolute(name) || name.split("/").some(part => !part || part === "." || part === "..") || /[\x00-\x1f\x7f\\]/.test(name)) fail("PATH");
}

function git(repoRoot, args, options = {}, input) {
  const env = { ...process.env, ...options.env };
  // No inherited repository redirection, replacement refs, config injection,
  // credentials or lazy network fetching. Only fixed Git plumbing commands run.
  for (const key of Object.keys(env)) if (/^(GIT_|GH_|GITHUB_)/.test(key)) delete env[key];
  Object.assign(env, { GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" });
  const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", ...args], {
    cwd: repoRoot, env, input, maxBuffer: LIMIT, timeout: 30_000,
  });
  if (result.error?.code === "ENOBUFS") fail("SIZE");
  if (result.error || result.status !== 0) fail("TOOL");
  return result.stdout;
}

function header(line, oid, type) {
  if (line === `${oid} missing`) fail("MISSING");
  const match = /^([0-9a-f]{40}) (blob|tree|commit|tag) (0|[1-9][0-9]*)$/.exec(line);
  if (!match) fail("MALFORMED");
  if (match[1] !== oid) fail("IDENTITY");
  if (match[2] !== type) fail("TYPE");
  const size = Number(match[3]);
  if (!Number.isSafeInteger(size) || size > OBJECT_LIMIT) fail("SIZE");
  return size;
}

function decodeObjects(output, entries) {
  if (!Buffer.isBuffer(output)) fail("MALFORMED");
  if (output.length > LIMIT || entries.length > COUNT_LIMIT) fail("SIZE");
  let offset = 0;
  const objects = [];
  for (const { oid, type } of entries) {
    if (!SHA.test(oid)) fail("INPUT");
    const end = output.indexOf(10, offset);
    if (end < 0) fail("MALFORMED");
    const size = header(output.subarray(offset, end).toString("utf8"), oid, type);
    offset = end + 1;
    if (offset + size >= output.length || output[offset + size] !== 10) fail("MALFORMED");
    const bytes = output.subarray(offset, offset + size);
    if (createHash("sha1").update(`${type} ${size}\0`).update(bytes).digest("hex") !== oid) fail("IDENTITY");
    objects.push(bytes);
    offset += size + 1;
  }
  if (offset !== output.length) fail("MALFORMED");
  return objects;
}

function utf8(bytes) {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text).equals(bytes)) fail("MALFORMED");
  return text;
}

// Per-operation budgets bound aggregate reads, tree entries and recursion.
function reader(repoRoot, options) {
  let bytes = 0;
  let count = 0;
  let treeEntries = 0;
  const cache = new Map();
  function objects(entries) {
    count += entries.length;
    if (count > COUNT_LIMIT) fail("SIZE");
    const input = entries.map(({ oid }) => {
      if (!SHA.test(oid)) fail("INPUT");
      return oid;
    }).join("\n") + "\n";
    // Check declared sizes before requesting any content, then recheck headers
    // and hash the actual content. Git itself does not hash loose objects here.
    const lines = utf8(git(repoRoot, ["cat-file", "--batch-check"], options, input)).split("\n");
    if (lines.pop() !== "" || lines.length !== entries.length) fail("MALFORMED");
    const sizes = entries.map(({ oid, type }, i) => header(lines[i], oid, type));
    bytes += sizes.reduce((a, b) => a + b, 0);
    if (bytes > LIMIT - COUNT_LIMIT * 80) fail("SIZE");
    const result = decodeObjects(git(repoRoot, ["cat-file", "--batch"], options, input), entries);
    if (result.some((value, i) => value.length !== sizes[i])) fail("MALFORMED");
    return result;
  }
  function object(oid, type) {
    const key = `${oid}:${type}`;
    if (!cache.has(key)) cache.set(key, objects([{ oid, type }])[0]);
    return cache.get(key);
  }
  function commitTree(sha) {
    const commit = utf8(object(sha, "commit"));
    const end = commit.indexOf("\n\n");
    if (end < 0) fail("MALFORMED");
    const lines = commit.slice(0, end).split("\n");
    if (!/^tree [0-9a-f]{40}$/.test(lines[0]) || lines.filter(line => line.startsWith("tree ")).length !== 1 || lines.some(line => line.startsWith("parent ") && !/^parent [0-9a-f]{40}$/.test(line))) fail("MALFORMED");
    return lines[0].slice(5);
  }
  function tree(oid) {
    const raw = object(oid, "tree");
    const entries = new Map();
    let offset = 0;
    while (offset < raw.length) {
      if (++treeEntries > COUNT_LIMIT) fail("SIZE");
      const space = raw.indexOf(32, offset);
      const nul = raw.indexOf(0, space + 1);
      if (space < offset || nul < space || nul + 21 > raw.length) fail("MALFORMED");
      const mode = raw.subarray(offset, space).toString("utf8");
      const name = utf8(raw.subarray(space + 1, nul));
      assertRelativePath(name);
      if (name.includes("/") || entries.has(name) || !/^(40000|100644|100755|120000|160000)$/.test(mode)) fail("MALFORMED");
      entries.set(name, { name, mode, oid: raw.subarray(nul + 1, nul + 21).toString("hex") });
      offset = nul + 21;
    }
    return entries;
  }
  function lookup(root, name) {
    assertRelativePath(name);
    const parts = name.split("/");
    if (parts.length > 32) fail("SIZE");
    let entry = { oid: root, mode: "40000" };
    for (const part of parts) {
      if (entry.mode !== "40000") fail("TYPE");
      entry = tree(entry.oid).get(part);
      if (!entry) fail("MISSING");
    }
    return entry;
  }
  return { objects, commitTree, tree, lookup };
}

/** The default is the locally stored origin/main ref, never a network lookup.
 * Explicit baseSha accepts only a full SHA. Both sources are non-authoritative.
 * Resolve each repository/selection once per process; no fallback on failure.
 */
export function resolveLocalBaseline(repoRoot, options = {}) {
  if (options.baseSha !== undefined && !SHA.test(options.baseSha)) fail("INPUT");
  const key = JSON.stringify([path.resolve(repoRoot), options.baseSha ?? null]);
  if (!bases.has(key)) {
    let sha = options.baseSha;
    if (sha === undefined) {
      const ref = utf8(git(repoRoot, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes/origin/main"], options)).trim();
      if (!ref) fail("MISSING");
      const match = /^refs\/remotes\/origin\/main ([0-9a-f]{40})$/.exec(ref);
      if (!match) fail("INPUT");
      sha = match[1];
    }
    if (!SHA.test(sha)) fail("INPUT");
    const root = reader(repoRoot, options).commitTree(sha);
    bases.set(key, Object.freeze({ sha, root, source: `${NOTICE}; ${options.baseSha ? "explicit local commit" : "local refs/remotes/origin/main"} @ ${sha}` }));
  }
  return bases.get(key);
}

function blobEntry(entry) {
  if (!["100644", "100755"].includes(entry.mode)) fail("TYPE");
  return { oid: entry.oid, type: "blob" };
}

export function readLocalBaselineFile(repoRoot, relativePath, options = {}) {
  const base = resolveLocalBaseline(repoRoot, options);
  const read = reader(repoRoot, options);
  const entry = blobEntry(read.lookup(base.root, relativePath));
  return { text: utf8(read.objects([entry])[0]), source: base.source };
}

/** Decode exactly the requested blobs, including zero-byte TypeScript modules. */
export function decodeBlobBatch(output, entries) {
  if (!entries.length || new Set(entries.map(entry => entry.name)).size !== entries.length) fail("MALFORMED");
  for (const { name } of entries) assertRelativePath(name);
  return decodeObjects(output, entries.map(entry => ({ ...entry, type: "blob" })))
    .map((bytes, i) => ({ name: entries[i].name, source: utf8(bytes) }));
}

export function readLocalBaselineMiddlewareSources(repoRoot, options = {}) {
  const base = resolveLocalBaseline(repoRoot, options);
  const read = reader(repoRoot, options);
  const main = "src/middleware.ts";
  const entries = [{ name: main, ...blobEntry(read.lookup(base.root, main)) }];
  const directory = "src/lib/middleware";
  const start = read.lookup(base.root, directory);
  if (start.mode !== "40000") fail("TYPE");
  function walk(oid, prefix, depth) {
    if (depth > 32) fail("SIZE");
    for (const entry of read.tree(oid).values()) {
      const name = `${prefix}/${entry.name}`;
      assertRelativePath(name);
      if (entry.mode === "40000" && !name.endsWith(".ts")) walk(entry.oid, name, depth + 1);
      else {
        const blob = blobEntry(entry);
        if (name.endsWith(".ts")) entries.push({ name, ...blob });
      }
    }
  }
  walk(start.oid, directory, 0);
  entries.sort((a, b) => a.name === main ? -1 : b.name === main ? 1 : a.name < b.name ? -1 : 1);
  const files = read.objects(entries).map((bytes, i) => ({ name: entries[i].name, source: utf8(bytes) }));
  return { files, sources: entries.map(() => base.source) };
}

/** Compare the working fixture to the selected local baseline, then re-derive
 * its inventory from the pinned local monolith. All are PR-controlled checks;
 * neither comparison supplies independent tamper resistance.
 */
export function loadLocalExportSurface(repoRoot, fixturePath, provenance, options = {}) {
  assertRelativePath(fixturePath);
  const origin = readLocalBaselineFile(repoRoot, fixturePath, options);
  let bytes;
  let fd;
  try {
    fd = openSync(path.join(repoRoot, fixturePath), constants.O_RDONLY | constants.O_NOFOLLOW);
    const buffer = Buffer.alloc(OBJECT_LIMIT + 1);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    if (size > OBJECT_LIMIT) fail("SIZE");
    bytes = utf8(buffer.subarray(0, size));
  } catch (error) {
    if (error.message.startsWith("SPLIT_BASE_")) throw error;
    fail("TOOL");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (bytes !== origin.text) throw new Error(`SPLIT_BASE_FIXTURE: differs byte-for-byte from selected local baseline; ${NOTICE}`);
  let fixture;
  try { fixture = JSON.parse(bytes); } catch { fail("MALFORMED"); }
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) fail("MALFORMED");
  if (!provenance || !SHA.test(provenance.sha) || fixture.sha !== provenance.sha || fixture.file !== provenance.file) throw new Error(`SPLIT_PROVENANCE: recorded commit/path mismatch; ${NOTICE}`);
  const read = reader(repoRoot, options);
  const root = read.commitTree(provenance.sha);
  const before = utf8(read.objects([blobEntry(read.lookup(root, provenance.file))])[0]);
  let derived;
  try { derived = provenance.derive(before, provenance.file); }
  catch { throw new Error(`SPLIT_PROVENANCE: local monolith derivation failed; ${NOTICE}`); }
  const surface = validateExportSurface(fixture, "local fixture");
  for (const key of ["all", "values", "types"]) {
    if (!surface[key].length || JSON.stringify(surface[key]) !== JSON.stringify(derived[key])) throw new Error(`SPLIT_PROVENANCE: partition differs from pinned local monolith or is empty; ${NOTICE}`);
  }
  return { bytes, source: origin.source, surface };
}
export function validateExportSurface(surface) {
  const source = NOTICE;
  if (!surface || typeof surface !== "object" || Array.isArray(surface)) throw new Error(`${source}: export surface must be an object`);
  if ("sha" in surface && !SHA.test(surface.sha)) throw new Error(`${source}: export surface sha must be 40 lowercase hex characters`);
  if ("file" in surface && (typeof surface.file !== "string" || !surface.file)) throw new Error(`${source}: export surface file must be a non-empty string`);
  /** @type {{ all: string[], values: string[], types: string[] }} */
  const groups = { all: [], values: [], types: [] };
  for (const key of ["all", "values", "types"]) {
    const names = surface[key];
    if (!Array.isArray(names)) throw new Error(`${source}: export surface ${key} must be an array`);
    if (names.some(name => typeof name !== "string" || !name)) throw new Error(`${source}: export surface ${key} contains an invalid name`);
    if (new Set(names).size !== names.length) throw new Error(`${source}: export surface ${key} contains a duplicate name`);
    groups[key] = [...names];
  }
  const overlap = groups.values.filter(name => groups.types.includes(name));
  if (overlap.length) throw new Error(`${source}: export surface classifies a name as both value and type`);
  const partition = new Set([...groups.values, ...groups.types]);
  const missing = groups.all.filter(name => !partition.has(name));
  const extra = [...partition].filter(name => !groups.all.includes(name));
  if (missing.length || extra.length) throw new Error(`${source}: export surface partition drifted`);
  return groups;
}
