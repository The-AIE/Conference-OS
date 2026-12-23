#!/usr/bin/env node
// Copyright (c) 2026 Mark R. Hinkle
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * What the public ConferenceOS export removes from history (#2238, #2231
 * option B), and the checks that make the rewrite safe.
 *
 * Two lists live next to this file:
 *
 *   public-history-paths.txt
 *     Paths removed from EVERY commit (git filter-repo --invert-paths).
 *     Each must already be gone from the tree being published; `check`
 *     refuses otherwise, because filter-repo would silently drop a live file.
 *
 *   public-history-superseded-paths.txt
 *     Live paths whose EARLIER versions held private data. Every historical
 *     blob except the current one is stripped (--strip-blobs-with-ids), so
 *     the published history only ever shows the current, safe content.
 *
 * Usage (scrub-public-history.sh runs these against the clone being scrubbed):
 *   node scripts/oss/public-history-plan.mjs check  <repo>   # safe to rewrite?
 *   node scripts/oss/public-history-plan.mjs paths           # strip list, clean
 *   node scripts/oss/public-history-plan.mjs blobs  <repo>   # ids to strip
 *   node scripts/oss/public-history-plan.mjs verify <repo> [tree]  # after filter-repo
 *   node scripts/oss/public-history-plan.mjs remap-gitleaksignore <repo>
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const PATHS_FILE = join(here, "public-history-paths.txt");
export const SUPERSEDED_FILE = join(here, "public-history-superseded-paths.txt");

/**
 * Parse a path list. Blank lines and `#` comments are ignored. Only literal
 * repository-relative paths are accepted (a trailing `/` marks a directory),
 * so the live-path guard can match exactly what filter-repo will remove.
 */
export function parsePathList(text) {
  const paths = [];
  const lines = String(text).split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const where = `line ${i + 1}`;
    if (/^(glob|regex|literal):/.test(line)) {
      throw new Error(`${where}: only literal paths are supported (${line})`);
    }
    if (line.startsWith("/") || line.split("/").includes("..")) {
      throw new Error(`${where}: path must be repository-relative (${line})`);
    }
    if (/[*?[\]]/.test(line)) {
      throw new Error(`${where}: wildcards are not supported (${line})`);
    }
    paths.push(line);
  });
  return paths;
}

/** filter-repo literal semantics: an exact file, or anything under a directory. */
export function pathMatches(entry, file) {
  if (entry.endsWith("/")) return file.startsWith(entry);
  return file === entry || file.startsWith(`${entry}/`);
}

/** Entries from the strip list that still match a tracked file. */
export function livePaths(entries, trackedFiles) {
  return entries.filter((entry) =>
    trackedFiles.some((file) => pathMatches(entry, file))
  );
}

function git(repo, args) {
  return execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
}

// NUL-separated output, so a path with a quote, a non-ASCII character or a
// newline comes back as itself instead of git's C-quoted form.
function nulList(text) {
  return text
    .split("\0")
    .map((entry) => entry.replace(/^\n+/, ""))
    .filter(Boolean);
}

export const EMPTY_BLOB = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

export function trackedFiles(repo, rev = "HEAD") {
  return nulList(git(repo, ["ls-tree", "-r", "-z", "--name-only", rev]));
}

/** Map of blob id -> paths, for every blob in a tree. */
export function treeBlobs(repo, rev = "HEAD") {
  const byId = new Map();
  for (const entry of nulList(git(repo, ["ls-tree", "-r", "-z", rev]))) {
    const tab = entry.indexOf("\t");
    const [, type, id] = entry.slice(0, tab).split(" ");
    if (type !== "blob") continue;
    const path = entry.slice(tab + 1);
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(path);
  }
  return byId;
}

// Default scope is `--all`: the history rewrite itself may operate on every ref.
function historyScopeArgs(rev) {
  return rev ? [rev] : ["--all"];
}

/**
 * Every (path, blob) pair in the walked history. `--full-history`, so
 * merges that git would simplify away still count.
 */
export function historyBlobPaths(repo, { rev } = {}) {
  const pairs = [];
  const tokens = git(repo, [
    "log", ...historyScopeArgs(rev), "--full-history", "-m", "--raw", "--no-abbrev",
    "--no-renames", "-z", "--format=",
  ]).split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const header = tokens[i].replace(/^\n+/, "");
    if (!header.startsWith(":")) continue;
    const [, , oldId, newId] = header.slice(1).split(" ");
    const path = tokens[i + 1];
    i += 1;
    for (const id of [oldId, newId]) {
      if (id && !/^0+$/.test(id)) pairs.push({ path, id });
    }
  }
  return pairs;
}

/** Every distinct blob a path has held in the walked history, oldest first. */
export function historicalBlobIds(repo, path, { rev } = {}) {
  const commits = git(repo, [
    "log", ...historyScopeArgs(rev), "--full-history", "--format=%H", "--reverse", "--", path,
  ])
    .split("\n")
    .filter(Boolean);
  const ids = [];
  for (const commit of commits) {
    let id = "";
    try {
      id = git(repo, ["rev-parse", "--verify", "--quiet", `${commit}:${path}`]).trim();
    } catch {
      continue; // the commit deleted the path
    }
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Blob ids to strip: every historical version except `rev`'s. `scope.rev` limits the walk. */
export function supersededBlobIds(repo, path, rev = "HEAD", scope = {}) {
  const current = git(repo, ["rev-parse", `${rev}:${path}`]).trim();
  return historicalBlobIds(repo, path, { rev: scope.rev }).filter((id) => id !== current);
}

export function loadLists() {
  return {
    strip: parsePathList(readFileSync(PATHS_FILE, "utf8")),
    superseded: parsePathList(readFileSync(SUPERSEDED_FILE, "utf8")),
  };
}

const isStripped = (strip) => (file) => strip.some((entry) => pathMatches(entry, file));

/** Problems that make a rewrite unsafe. Empty array means go. */
export function checkPlan(repo, lists = loadLists(), { rev } = {}) {
  const treeRev = rev || "HEAD";
  const problems = [];
  const files = trackedFiles(repo, treeRev);
  for (const entry of livePaths(lists.strip, files)) {
    problems.push(
      `still tracked at ${treeRev}, remove it in a normal PR first: ${entry}`
    );
  }
  const head = treeBlobs(repo, treeRev);
  const strippedIds = new Set();
  for (const path of lists.superseded) {
    if (!files.includes(path)) {
      problems.push(`superseded path is not tracked at ${treeRev}: ${path}`);
      continue;
    }
    // --strip-blobs-with-ids removes a blob wherever it appears, so an old
    // version that matches some other live file would delete that file.
    for (const id of supersededBlobIds(repo, path, treeRev, { rev })) {
      strippedIds.add(id);
      const live = head.get(id);
      if (live) {
        problems.push(
          `an earlier version of ${path} (${id}) is live at ${treeRev} as ${live.join(", ")}; stripping it would delete that file`
        );
      }
    }
  }
  // Path stripping does not follow content. If a stripped file's content also
  // lived under another path (a rename or a copy), that path keeps it.
  const stripped = isStripped(lists.strip);
  const pairs = historyBlobPaths(repo, { rev });
  const privateIds = new Set(
    pairs.filter((p) => stripped(p.path) && p.id !== EMPTY_BLOB).map((p) => p.id)
  );
  const reported = new Set();
  for (const { path, id } of pairs) {
    // Skip content that is removed anyway: stripped paths, blobs stripped by
    // id (earlier versions of superseded files), and content still live.
    if (!privateIds.has(id) || stripped(path) || strippedIds.has(id) || head.has(id) || reported.has(path)) continue;
    const from = pairs.find((p) => p.id === id && stripped(p.path))?.path;
    problems.push(
      `content of stripped ${from} also lived at ${path}; list that path too`
    );
    reported.add(path);
  }
  return problems;
}

/** After filter-repo: nothing listed survives anywhere in history. */
export function verifyScrubbed(repo, lists = loadLists(), expectedTree = null) {
  const problems = [];
  if (expectedTree) {
    const tree = git(repo, ["rev-parse", "HEAD^{tree}"]).trim();
    if (tree !== expectedTree) {
      problems.push(`HEAD tree changed: ${expectedTree} before, ${tree} after`);
    }
  }
  const seen = new Set(pairsPaths(historyBlobPaths(repo)));
  for (const entry of lists.strip) {
    const hit = [...seen].find((file) => pathMatches(entry, file));
    if (hit) problems.push(`still in history: ${hit}`);
  }
  for (const path of lists.superseded) {
    const ids = historicalBlobIds(repo, path);
    if (ids.length > 1) {
      problems.push(`${path} still has ${ids.length - 1} earlier version(s)`);
    }
  }
  return problems;
}

function pairsPaths(pairs) {
  return pairs.map((p) => p.path);
}

/**
 * Rewrite `.gitleaksignore` fingerprints (`<commit>:<path>:<rule>:<line>`)
 * after a history rewrite. Each commit id is mapped through filter-repo's
 * commit-map; an entry whose commit was pruned or whose path was stripped is
 * dropped, since the finding no longer exists. Comments, blank lines and
 * tree-only fingerprints pass through unchanged.
 */
export function remapGitleaksIgnore(text, commitMap, stripped) {
  let mapped = 0;
  let dropped = 0;
  const out = [];
  for (const line of String(text).split("\n")) {
    const m = line.match(/^([0-9a-f]{40}):(.+?):([^:]+):(\d+)$/);
    if (!m) {
      out.push(line);
      continue;
    }
    const [, commit, path, rule, lineNo] = m;
    const next = commitMap.get(commit);
    if (!next || /^0+$/.test(next) || stripped(path)) {
      dropped += 1;
      continue;
    }
    out.push(`${next}:${path}:${rule}:${lineNo}`);
    mapped += 1;
  }
  return { text: out.join("\n"), mapped, dropped };
}

export function readCommitMap(repo) {
  const file = join(git(repo, ["rev-parse", "--absolute-git-dir"]).trim(), "filter-repo", "commit-map");
  const map = new Map();
  for (const line of readFileSync(file, "utf8").split("\n").slice(1)) {
    const [from, to] = line.trim().split(/\s+/);
    if (from && to) map.set(from, to);
  }
  return map;
}

function main(argv) {
  const [command, repo = ".", extra] = argv;
  if (command === "check" || command === "verify") {
    const problems =
      command === "check"
        ? checkPlan(repo)
        : verifyScrubbed(repo, loadLists(), extra || null);
    for (const p of problems) console.error(`${command}: ${p}`);
    if (problems.length) process.exit(1);
    console.log(`${command}: OK`);
    return;
  }
  if (command === "paths") {
    // Clean literal list for git filter-repo --paths-from-file.
    const { strip } = loadLists();
    process.stdout.write(strip.map((path) => `${path}\n`).join(""));
    return;
  }
  if (command === "blobs") {
    const { superseded } = loadLists();
    const head = treeBlobs(repo);
    const ids = new Set();
    for (const path of superseded) {
      for (const id of supersededBlobIds(repo, path)) {
        if (head.has(id)) {
          console.error(`blobs: ${id} (an earlier ${path}) is live at HEAD; refusing`);
          process.exit(1);
        }
        ids.add(id);
      }
    }
    process.stdout.write([...ids].map((id) => `${id}\n`).join(""));
    return;
  }
  if (command === "remap-gitleaksignore") {
    const file = join(repo, ".gitleaksignore");
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      console.log("remap-gitleaksignore: no .gitleaksignore");
      return;
    }
    const { strip } = loadLists();
    const result = remapGitleaksIgnore(text, readCommitMap(repo), isStripped(strip));
    writeFileSync(file, result.text);
    console.log(
      `remap-gitleaksignore: ${result.mapped} fingerprint(s) remapped, ${result.dropped} dropped`
    );
    return;
  }
  console.error("usage: public-history-plan.mjs check|paths|blobs|verify|remap-gitleaksignore <repo> [expected-tree]");
  process.exit(2);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2));
}
