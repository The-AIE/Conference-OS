/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { REPOSITORY_LOCATION_VARS } from "./pinned-history.mjs";

const SHA = /^[0-9a-f]{40}$/;
const LIMIT = 32 * 1024 * 1024;
const REHEARSAL_REPOSITORY = "https://github.com/The-AIE/Conference-OS";

function assertRelativePath(name) {
  if (typeof name !== "string" || !name || path.isAbsolute(name) || name.split("/").some(part => !part || part === "." || part === "..") || /[\x00-\x1f\\]/.test(name)) {
    throw new Error(`SPLIT_BASE_PATH: invalid path ${JSON.stringify(name)}`);
  }
}

function run(repoRoot, command, args, source, options = {}) {
  const env = { ...process.env, ...options.env, GIT_NO_REPLACE_OBJECTS: "1", NO_COLOR: "1" };
  for (const name of REPOSITORY_LOCATION_VARS) delete env[name];
  let commandArgs = args;
  if (options.gitSafeDirectory !== undefined) {
    if (command !== "git" || options.gitSafeDirectory !== repoRoot || path.resolve(repoRoot) !== repoRoot) {
      throw new Error(`${source}: invalid Git safe-directory scope`);
    }
    commandArgs = ["-c", `safe.directory=${repoRoot}`, ...args];
  }
  const result = spawnSync(command, commandArgs, {
    cwd: repoRoot, env, input: options.input, encoding: options.binary ? undefined : "utf8",
    maxBuffer: LIMIT, timeout: 30_000,
  });
  if (result.status !== 0) throw new Error(`${source}: command failed or required object is unavailable`);
  return result.stdout;
}

function decodeMountPath(value) {
  return value.replace(/\\(040|011|012|134)/g, (_, code) => ({ "040": " ", "011": "\t", "012": "\n", "134": "\\" })[code]);
}

function readOnlyMount(mountInfo, sourceRoot) {
  const matches = mountInfo.split("\n").filter(Boolean).filter(line => {
    const fields = line.split(" - ", 1)[0].split(" ");
    return fields.length >= 6 && decodeMountPath(fields[4]) === sourceRoot && fields[5].split(",").includes("ro");
  });
  return matches.length === 1;
}

/** Pinned rehearsal workflows mount the runner checkout read-only at /source,
 * then copy it to mutable /work. The read-only Git directory is the authority:
 * PR code can change /work before Vitest, but cannot substitute its source ref.
 */
function resolveRehearsalBase(repoRoot, options, diagnostic) {
  const injected = options.rehearsalAuthority;
  if (!injected && path.resolve(repoRoot) !== "/work") return null;
  const sourceRoot = injected?.sourceRoot ?? "/source";
  const mountInfo = injected?.mountInfo ?? readFileSync("/proc/self/mountinfo", "utf8");
  if (realpathSync(sourceRoot) !== sourceRoot || path.resolve(repoRoot) === sourceRoot || !readOnlyMount(mountInfo, sourceRoot)) throw new Error("invalid rehearsal mount");
  // Git rejects the runner-owned bind mount when the pinned container runs as
  // root. Trust only this already validated read-only path, and only through
  // per-process `-c`; never persist config or configure a wildcard directory.
  const sourceOptions = { ...options, gitSafeDirectory: sourceRoot };
  const top = run(sourceRoot, "git", ["rev-parse", "--show-toplevel"], diagnostic, sourceOptions).trim();
  if (top !== sourceRoot) throw new Error("invalid rehearsal repository root");
  const repository = run(sourceRoot, "git", ["config", "--get", "remote.origin.url"], diagnostic, sourceOptions).trim().replace(/\.git$/, "");
  if (repository !== REHEARSAL_REPOSITORY) throw new Error("repository mismatch");
  const checkedOut = run(sourceRoot, "git", ["rev-parse", "HEAD"], diagnostic, sourceOptions).trim();
  const workHead = run(repoRoot, "git", ["rev-parse", "HEAD"], diagnostic, options).trim();
  if (!SHA.test(checkedOut) || workHead !== checkedOut) throw new Error("checkout mismatch");
  const refs = run(sourceRoot, "git", ["for-each-ref", "--format=%(refname)%09%(objectname)", "refs/remotes/pull"], diagnostic, sourceOptions).trim().split("\n").filter(Boolean);
  if (refs.length !== 1) throw new Error("pull ref mismatch");
  const ref = /^(refs\/remotes\/pull\/[1-9][0-9]*\/merge)\t([0-9a-f]{40})$/.exec(refs[0]);
  if (!ref || ref[2] !== checkedOut) throw new Error("pull ref mismatch");
  const commit = run(sourceRoot, "git", ["cat-file", "commit", checkedOut], diagnostic, sourceOptions);
  const parents = commit.split("\n\n", 1)[0].split("\n").filter(line => line.startsWith("parent ")).map(line => line.slice(7));
  if (parents.length !== 2 || !parents.every(parent => SHA.test(parent))) throw new Error("merge parent mismatch");
  for (const oid of [checkedOut, ...parents]) run(sourceRoot, "git", ["cat-file", "-e", `${oid}^{commit}`], diagnostic, sourceOptions);
  return { sha: parents[0], head: parents[1], authority: `runner read-only PR merge The-AIE/Conference-OS:${ref[1]}` };
}

/** Resolve authority once per read, then use only immutable object IDs.
 * CI event data is supplied by the runner; rehearsals use the runner checkout's
 * read-only pull-merge ref; local PR metadata comes from gh's checked-out-branch
 * lookup (including its upstream selection for forks).
 * Never use an ambient remote-tracking ref or branch-owned fallback fixture.
 */
export function resolveSplitBase(repoRoot, options = {}) {
  const env = options.env ?? process.env;
  const diagnostic = "SPLIT_BASE_UNAVAILABLE";
  try {
    let sha;
    let head;
    let authority;
    if (env.GITHUB_ACTIONS === "true") {
      const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
      if (!env.GITHUB_REPOSITORY || event.repository?.full_name !== env.GITHUB_REPOSITORY) throw new Error("repository mismatch");
      if (["pull_request", "pull_request_target"].includes(env.GITHUB_EVENT_NAME)) {
        const pr = event.pull_request;
        if (pr?.base?.repo?.full_name !== env.GITHUB_REPOSITORY || !pr.base.ref || (env.GITHUB_BASE_REF && env.GITHUB_BASE_REF !== pr.base.ref)) throw new Error("base mismatch");
        sha = pr.base.sha;
        head = pr.head?.sha;
        authority = `runner PR base ${env.GITHUB_REPOSITORY}:${pr.base.ref}`;
        // A synthetic merge checkout is also supported, including depth one.
        const checkedOut = run(repoRoot, "git", ["rev-parse", "HEAD"], diagnostic, options).trim();
        if (checkedOut !== head) {
          const commit = run(repoRoot, "git", ["cat-file", "commit", checkedOut], diagnostic, options);
          const parents = commit.split("\n\n", 1)[0].split("\n").filter(line => line.startsWith("parent ")).map(line => line.slice(7));
          if (parents.length !== 2 || parents[0] !== sha || parents[1] !== head) throw new Error("checkout mismatch");
        }
      } else if (env.GITHUB_EVENT_NAME === "push" && event.ref === `refs/heads/${event.repository.default_branch}` && event.ref === env.GITHUB_REF) {
        sha = event.after;
        head = run(repoRoot, "git", ["rev-parse", "HEAD"], diagnostic, options).trim();
        if (sha !== head) throw new Error("checkout mismatch");
        authority = `runner default-branch push ${env.GITHUB_REPOSITORY}`;
      } else if (["schedule", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)) {
        const defaultBranch = event.repository.default_branch;
        const defaultRef = `refs/heads/${defaultBranch}`;
        if (!defaultBranch || env.GITHUB_REF !== defaultRef) throw new Error("default ref mismatch");
        if (env.GITHUB_EVENT_NAME === "workflow_dispatch" && event.ref !== defaultBranch) throw new Error("dispatch ref mismatch");
        sha = env.GITHUB_SHA;
        head = run(repoRoot, "git", ["rev-parse", "HEAD"], diagnostic, options).trim();
        if (!SHA.test(sha) || sha !== head) throw new Error("checkout mismatch");
        authority = `runner default-branch ${env.GITHUB_EVENT_NAME} ${env.GITHUB_REPOSITORY}`;
      } else throw new Error("unsupported runner event");
    } else {
      const rehearsal = resolveRehearsalBase(repoRoot, options, diagnostic);
      if (rehearsal) {
        ({ sha, head, authority } = rehearsal);
      } else {
        const pr = JSON.parse(run(repoRoot, "gh", ["pr", "view", "--json", "baseRefOid,headRefOid,url"], diagnostic, options));
        sha = pr.baseRefOid;
        head = pr.headRefOid;
        if (!SHA.test(head)) throw new Error("invalid PR head");
        // Allows local, unpushed commits atop the PR head, never an unrelated PR.
        run(repoRoot, "git", ["merge-base", "--is-ancestor", head, "HEAD"], diagnostic, options);
        authority = `GitHub PR ${pr.url}`;
      }
    }
    if (!SHA.test(sha) || !SHA.test(head)) throw new Error("invalid commit identity");
    run(repoRoot, "git", ["cat-file", "-e", `${sha}^{commit}`], diagnostic, options);
    return { sha, source: `${authority} @ ${sha}` };
  } catch {
    throw new Error(`${diagnostic}: cannot establish checked-out PR/default-branch authority; provide runner event evidence or authenticated gh PR metadata and fetch the base commit`);
  }
}

export function validateExportSurface(surface, source) {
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
  if (overlap.length) throw new Error(`${source}: export surface classifies ${overlap.join(", ")} as both value and type`);
  const partition = new Set([...groups.values, ...groups.types]);
  const missing = groups.all.filter(name => !partition.has(name));
  const extra = [...partition].filter(name => !groups.all.includes(name));
  if (missing.length || extra.length) throw new Error(`${source}: export surface partition drifted; unclassified [${missing.join(", ")}]; extra [${extra.join(", ")}]`);
  return groups;
}

// Legacy API names retained for callers; origin/main is not consulted.
export function readOriginMainFile(repoRoot, relativePath, options = {}) {
  assertRelativePath(relativePath);
  const base = resolveSplitBase(repoRoot, options);
  const source = `${base.source}:${relativePath}`;
  const text = run(repoRoot, "git", ["show", `${base.sha}:${relativePath}`], `SPLIT_BASE_READ ${source}`, options);
  if (!text.length) throw new Error(`SPLIT_BASE_READ ${source}: empty output`);
  return { text, source };
}

/** Both fixtures must match the authoritative base AND the immutable monolith.
 * No shallow-checkout skip: fetch the recorded split commit if it is absent.
 */
export function loadAnchoredExportSurface(repoRoot, fixturePath, provenance, options = {}) {
  assertRelativePath(fixturePath);
  const bytes = readFileSync(path.join(repoRoot, fixturePath), "utf8");
  const origin = readOriginMainFile(repoRoot, fixturePath, options);
  if (bytes !== origin.text) throw new Error(`${fixturePath} differs byte-for-byte from authoritative base; source: ${origin.source}`);
  const fixture = JSON.parse(bytes);
  if (!provenance || !SHA.test(provenance.sha) || fixture.sha !== provenance.sha || fixture.file !== provenance.file) throw new Error(`SPLIT_PROVENANCE ${fixturePath}: recorded split commit/path does not match the exact pin`);
  assertRelativePath(provenance.file);
  const source = `${provenance.sha}:${provenance.file}`;
  const before = run(repoRoot, "git", ["show", source], `SPLIT_PROVENANCE ${source}: fetch the pinned split commit`, options);
  const derived = provenance.derive(before, provenance.file);
  const surface = validateExportSurface(fixture, fixturePath);
  for (const key of ["all", "values", "types"]) {
    if (!surface[key].length || JSON.stringify(surface[key]) !== JSON.stringify(derived[key])) throw new Error(`SPLIT_PROVENANCE ${fixturePath}: ${key} differs from pinned monolith ${source} or is empty`);
  }
  return { bytes, source: origin.source, surface };
}

/** Decode exactly the requested blobs; sizes are bytes, not UTF-16 characters. */
export function decodeBlobBatch(output, entries, source) {
  const fail = () => { throw new Error(`SPLIT_BASE_BATCH ${source}: malformed, missing, duplicate or unexpected entry`); };
  if (!Buffer.isBuffer(output) || output.length > LIMIT || !entries.length) fail();
  const paths = new Set();
  let offset = 0;
  const files = [];
  for (const { name, oid } of entries) {
    assertRelativePath(name);
    if (paths.has(name) || !SHA.test(oid)) fail();
    paths.add(name);
    const end = output.indexOf(10, offset);
    if (end < 0) fail();
    const match = /^([0-9a-f]{40}) blob ([1-9][0-9]*)$/.exec(output.subarray(offset, end).toString("ascii"));
    if (!match || match[1] !== oid) fail();
    const size = Number(match[2]);
    offset = end + 1;
    if (!Number.isSafeInteger(size) || size > LIMIT || offset + size >= output.length || output[offset + size] !== 10) fail();
    const blob = output.subarray(offset, offset + size);
    const text = blob.toString("utf8");
    if (!Buffer.from(text).equals(blob) || createHash("sha1").update(`blob ${size}\0`).update(blob).digest("hex") !== oid) fail();
    files.push({ name, source: text });
    offset += size + 1;
  }
  if (offset !== output.length) fail();
  return files;
}

export function readOriginMainMiddlewareSources(repoRoot, options = {}) {
  const base = resolveSplitBase(repoRoot, options);
  const source = `${base.source}:src/middleware.ts,src/lib/middleware`;
  const tree = run(repoRoot, "git", ["ls-tree", "-rz", base.sha, "--", "src/middleware.ts", "src/lib/middleware"], `SPLIT_BASE_READ ${source}`, { ...options, binary: true });
  const listed = tree.toString("utf8");
  if (!Buffer.from(listed).equals(tree)) throw new Error(`SPLIT_BASE_READ ${source}: invalid path encoding`);
  const entries = [];
  const seen = new Set();
  if (!listed.endsWith("\0")) throw new Error(`SPLIT_BASE_READ ${source}: missing tree entries`);
  for (const record of listed.slice(0, -1).split("\0")) {
    const match = /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/.exec(record);
    if (!match) throw new Error(`SPLIT_BASE_READ ${source}: malformed tree entry`);
    const [, , oid, name] = match;
    assertRelativePath(name);
    if (seen.has(name) || (name !== "src/middleware.ts" && !name.startsWith("src/lib/middleware/"))) throw new Error(`SPLIT_BASE_READ ${source}: duplicate or unexpected path`);
    seen.add(name);
    if (name.endsWith(".ts")) entries.push({ name, oid });
  }
  if (!seen.has("src/middleware.ts")) throw new Error(`SPLIT_BASE_READ ${source}: missing middleware entry`);
  entries.sort((a, b) => a.name === "src/middleware.ts" ? -1 : b.name === "src/middleware.ts" ? 1 : a.name < b.name ? -1 : 1);
  const output = run(repoRoot, "git", ["cat-file", "--batch"], `SPLIT_BASE_BATCH ${source}`, { ...options, binary: true, input: entries.map(entry => entry.oid).join("\n") + "\n" });
  return { files: decodeBlobBatch(output, entries, source), sources: entries.map(entry => `${base.source}:${entry.name} (${entry.oid})`) };
}
