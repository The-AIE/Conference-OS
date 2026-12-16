/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import path from "node:path";
import * as baseline from "./lib/split-surface-baseline.mjs";
import { publicSurface as dataSurface } from "./check-data-subject-rights-split.mjs";
import { publicSurface as installSurface } from "./check-install-updates-split.mjs";

const FIXTURES = [
  "tests/fixtures/split-base-surfaces/data-subject-rights.json",
  "tests/fixtures/split-base-surfaces/install-updates.json",
];
const SURFACE = { all: ["id", "keep", "Shape"], values: ["id", "keep"], types: ["Shape"] };
const MONOLITH = "export function id() {}\nexport const keep = true;\nexport type Shape = string;\n";
const MIDDLEWARE = [
  { name: "src/middleware.ts", source: "export const route = '/original';\n" },
  { name: "src/lib/middleware/nested/rules.ts", source: "export const rule = true;\n" },
  { name: "src/lib/middleware/routes.ts", source: "export const route = '/private';\n" },
];

// Register cleanup before initialization, so even a failed Git operation is covered.
function fixture(t) {
  mkdirSync(path.join(process.cwd(), ".audit"), { recursive: true });
  const dir = mkdtempSync(path.join(process.cwd(), ".audit/split-surface-baseline-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    assert.equal(existsSync(dir), false, "fixture cleanup must remove the entire repository");
  });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_") && !key.startsWith("GIT_CONFIG_")) delete env[key];
  const git = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  const write = (name, text) => {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  };
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  const commit = () => { git("add", "."); git("commit", "-m", "fixture"); return git("rev-parse", "HEAD"); };
  write("src/monolith.ts", MONOLITH);
  const pin = commit();
  const frozen = { sha: pin, file: "src/monolith.ts", ...SURFACE };
  for (const name of FIXTURES) write(name, JSON.stringify(frozen));
  for (const file of MIDDLEWARE) write(file.name, file.source);
  for (const name of ["src/lib/middleware/ignored.tsx", "src/lib/middleware/notes.md", "src/lib/middleware-other/no.ts", "src/unrelated.ts"]) write(name, "excluded\n");
  const base = commit();
  git("update-ref", "refs/remotes/origin/main", base);
  git("checkout", "-b", "topic");
  const options = { env: { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_REPOSITORY: "upstream/project", GITHUB_EVENT_PATH: path.join(dir, ".git/event.json") } };
  const event = (sha = base, ref = "main") => write(".git/event.json", JSON.stringify({ repository: { full_name: "upstream/project" }, pull_request: { base: { sha, ref, repo: { full_name: "upstream/project" } }, head: { sha: git("rev-parse", "HEAD") } } }));
  event();
  const provenance = { sha: pin, file: "src/monolith.ts", derive: dataSurface };
  return { dir, git, write, commit, base, pin, frozen, options, event, provenance };
}

for (const fixturePath of FIXTURES) {
  test(`${fixturePath} is byte-anchored to current origin/main`, (t) => {
    const f = fixture(t);
    const anchored = baseline.loadAnchoredExportSurface(f.dir, fixturePath, f.provenance, f.options);
    assert.equal(anchored.bytes, JSON.stringify(f.frozen));
    assert.deepEqual(anchored.surface, SURFACE);
    assert.match(anchored.source, new RegExp(f.base));
  });
  test(`${fixturePath} cannot replace current-main evidence`, (t) => {
    const f = fixture(t);
    const changed = { ...f.frozen, all: ["other", "Shape"], values: ["other"] };
    f.write(fixturePath, JSON.stringify(changed));
    f.write("src/monolith.ts", "export function other() {}\nexport type Shape = string;\n");
    f.commit();
    f.event();
    assert.throws(() => baseline.loadAnchoredExportSurface(f.dir, fixturePath, f.provenance, f.options), /differs byte-for-byte/);
  });
  for (const mutation of ["missing export", "value/type misclassification", "SHA substitution"]) {
    test(`${fixturePath} rejects coordinated base drift: ${mutation}`, (t) => {
      const f = fixture(t);
      const changed = structuredClone(f.frozen);
      if (mutation === "missing export") { changed.all = ["keep", "Shape"]; changed.values = ["keep"]; }
      if (mutation === "value/type misclassification") { changed.values = ["keep", "Shape"]; changed.types = ["id"]; }
      if (mutation === "SHA substitution") changed.sha = f.base;
      f.write(fixturePath, JSON.stringify(changed));
      f.write("src/monolith.ts", "export const Shape = '';\nexport type id = string;\n");
      const driftedBase = f.commit();
      f.git("update-ref", "refs/remotes/origin/main", driftedBase);
      f.event(driftedBase);
      const provenance = { ...f.provenance, derive: fixturePath.includes("install-updates") ? installSurface : dataSurface };
      assert.throws(() => baseline.loadAnchoredExportSurface(f.dir, fixturePath, provenance, f.options), /SPLIT_PROVENANCE/);
    });
  }
}

test("middleware baseline bytes and paths come directly from current origin/main", (t) => {
  const f = fixture(t);
  const actual = baseline.readOriginMainMiddlewareSources(f.dir, f.options);
  assert.deepEqual(actual.files, MIDDLEWARE);
  assert.ok(actual.sources.every(source => source.includes(f.base)));
});

test("a working-tree middleware addition cannot replace current-main evidence", (t) => {
  const f = fixture(t);
  f.write("src/lib/middleware/untracked.ts", "import 'forbidden';\n");
  assert.match(f.git("status", "--porcelain"), /\?\? src\/lib\/middleware\/untracked.ts/);
  f.write("src/middleware.ts", "export const route = '/changed';\n");
  rmSync(path.join(f.dir, "src/lib/middleware/routes.ts"));
  assert.deepEqual(baseline.readOriginMainMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
  f.commit();
  f.event();
  assert.deepEqual(baseline.readOriginMainMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
});

for (const layout of ["non-main base", "fork-style remote layout", "shallow checkout"]) {
  test(`base authority supports ${layout}`, (t) => {
    const f = fixture(t);
    f.write("src/middleware.ts", "wrong origin/main\n");
    const wrong = f.commit();
    f.git("update-ref", "refs/remotes/origin/main", wrong);
    f.event(f.base, "release");
    if (layout === "fork-style remote layout") {
      f.git("remote", "add", "origin", "https://example.invalid/fork/project.git");
      f.git("remote", "add", "upstream", "https://example.invalid/upstream/project.git");
      f.git("update-ref", "refs/remotes/upstream/release", f.base);
    }
    if (layout === "shallow checkout") {
      f.write(".git/shallow", `${f.base}\n`);
      assert.equal(f.git("rev-parse", "--is-shallow-repository"), "true");
    }
    assert.deepEqual(baseline.readOriginMainMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
  });
}

for (const fault of ["missing", "unreadable", "malformed", "wrong repository", "invalid SHA", "absent object"]) {
  test(`base authority fails closed: ${fault}`, (t) => {
    const f = fixture(t);
    if (fault === "missing") delete f.options.env.GITHUB_EVENT_PATH;
    if (fault === "unreadable") rmSync(f.options.env.GITHUB_EVENT_PATH);
    if (fault === "malformed") f.write(".git/event.json", "{");
    if (fault === "wrong repository") f.options.env.GITHUB_REPOSITORY = "other/project";
    if (fault === "invalid SHA") f.event("HEAD;touch bad");
    if (fault === "absent object") f.event("f".repeat(40));
    assert.throws(() => baseline.readOriginMainMiddlewareSources(f.dir, f.options), /SPLIT_BASE_UNAVAILABLE/);
  });
}

test("export-surface validation fails closed on duplicates and partition drift", () => {
  assert.deepEqual(baseline.validateExportSurface(SURFACE, "fixture"), SURFACE);
  assert.throws(() => baseline.validateExportSurface({ all: ["value", "value"], values: ["value"], types: ["Shape"] }, "fixture"), /fixture: export surface all contains a duplicate name/);
  assert.throws(() => baseline.validateExportSurface({ all: ["value", "Shape"], values: ["value"], types: ["Other"] }, "fixture"), /fixture: export surface partition drifted; unclassified \[Shape\]; extra \[Other\]/);
});

test("current-main read failures pin their source attribution", (t) => {
  const f = fixture(t);
  assert.throws(() => baseline.readOriginMainFile(f.dir, "missing.json", f.options), new RegExp(`SPLIT_BASE_READ.*${f.base}.*missing.json`));
});

for (const fault of ["malformed", "missing", "duplicate", "unexpected"]) {
  test(`middleware batch rejects ${fault} entries`, () => {
    const oid = "a".repeat(40);
    const entries = [{ name: "src/middleware.ts", oid }];
    const record = `${oid} blob 1\nx\n`;
    let output = record;
    if (fault === "malformed") output = `${oid} tree 1\nx\n`;
    if (fault === "missing") output = `${oid} missing\n`;
    if (fault === "duplicate") output += record;
    if (fault === "unexpected") output = record.replace(oid, "b".repeat(40));
    assert.throws(() => baseline.decodeBlobBatch(Buffer.from(output), entries, "fixture batch"), /SPLIT_BASE_BATCH/);
  });
}

test("fixture cleanup runs even after an initialization or assertion failure", () => {
  const callbacks = [];
  let dir;
  try {
    const f = fixture({ after: callback => callbacks.push(callback) });
    dir = f.dir;
    throw new Error("deliberate failure");
  } catch (error) {
    assert.match(error.message, /deliberate failure/);
  } finally {
    for (const callback of callbacks) callback();
  }
  assert.equal(existsSync(dir), false);
});

for (const fixturePath of FIXTURES) {
  for (const partition of ["values", "types"]) {
    test(`${fixturePath} requires its non-empty ${partition} partition`, (t) => {
      const f = fixture(t);
      const changed = structuredClone(f.frozen);
      changed[partition] = [];
      changed.all = [...changed.values, ...changed.types];
      f.write(fixturePath, JSON.stringify(changed));
      const base = f.commit();
      f.git("update-ref", "refs/remotes/origin/main", base);
      f.event(base);
      assert.throws(() => baseline.loadAnchoredExportSurface(f.dir, fixturePath, { ...f.provenance, derive: () => changed }, f.options), /SPLIT_PROVENANCE/);
    });
  }
}

test("a genuine depth-one clone requires and accepts explicitly fetched split provenance", (t) => {
  const f = fixture(t);
  const clone = path.join(f.dir, "shallow");
  f.git("clone", "--depth", "1", "--branch", "main", `file://${f.dir}`, clone);
  const originalGitDir = process.env.GIT_DIR;
  const originalGitWorkTree = process.env.GIT_WORK_TREE;
  process.env.GIT_DIR = path.join(f.dir, ".git");
  process.env.GIT_WORK_TREE = f.dir;
  t.after(() => {
    if (originalGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = originalGitDir;
    if (originalGitWorkTree === undefined) delete process.env.GIT_WORK_TREE;
    else process.env.GIT_WORK_TREE = originalGitWorkTree;
  });
  const git = (...args) => f.git("-C", clone, ...args);
  assert.equal(git("rev-parse", "--show-toplevel"), clone);
  assert.equal(git("rev-parse", "--is-shallow-repository"), "true");
  assert.deepEqual(baseline.readOriginMainMiddlewareSources(clone, f.options).files, MIDDLEWARE);
  assert.throws(() => baseline.loadAnchoredExportSurface(clone, FIXTURES[0], f.provenance, f.options), /SPLIT_PROVENANCE.*fetch the pinned split commit/);
  git("fetch", "--depth", "1", "origin", f.pin);
  assert.deepEqual(baseline.loadAnchoredExportSurface(clone, FIXTURES[0], f.provenance, f.options).surface, SURFACE);
});

test("a shallow PR merge checkout binds both parents to event evidence", (t) => {
  const f = fixture(t);
  f.write("topic.txt", "topic\n");
  const head = f.commit();
  f.event();
  f.git("checkout", "main");
  f.git("merge", "--no-ff", "topic", "-m", "merge fixture");
  f.write(".git/shallow", `${f.git("rev-parse", "HEAD")}\n`);
  assert.deepEqual(baseline.readOriginMainMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
  f.write(".git/event.json", JSON.stringify({ repository: { full_name: "upstream/project" }, pull_request: { base: { sha: head, ref: "main", repo: { full_name: "upstream/project" } }, head: { sha: head } } }));
  assert.throws(() => baseline.readOriginMainMiddlewareSources(f.dir, f.options), /SPLIT_BASE_UNAVAILABLE/);
});

test("default-branch push uses runner commit authority and rejects branch pushes", (t) => {
  const f = fixture(t);
  const event = { repository: { full_name: "upstream/project", default_branch: "main" }, ref: "refs/heads/main", after: f.base };
  f.options.env.GITHUB_EVENT_NAME = "push";
  f.options.env.GITHUB_REF = event.ref;
  f.write(".git/event.json", JSON.stringify(event));
  assert.deepEqual(baseline.readOriginMainMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
  event.ref = "refs/heads/topic";
  f.options.env.GITHUB_REF = event.ref;
  f.write(".git/event.json", JSON.stringify(event));
  assert.throws(() => baseline.readOriginMainMiddlewareSources(f.dir, f.options), /SPLIT_BASE_UNAVAILABLE/);
});

for (const eventName of ["schedule", "workflow_dispatch"]) {
  test(`default-branch ${eventName} binds the immutable checkout and rejects substituted authority`, (t) => {
    const f = fixture(t);
    const event = { repository: { full_name: "upstream/project", default_branch: "main" } };
    if (eventName === "workflow_dispatch") event.ref = "main";
    f.options.env.GITHUB_EVENT_NAME = eventName;
    f.options.env.GITHUB_REF = "refs/heads/main";
    f.options.env.GITHUB_SHA = f.base;
    f.write(".git/event.json", JSON.stringify(event));

    f.git("update-ref", "refs/remotes/origin/main", f.pin);
    assert.deepEqual(baseline.readOriginMainMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);

    for (const mutate of [
      () => { f.options.env.GITHUB_REPOSITORY = "other/project"; },
      () => { delete f.options.env.GITHUB_REPOSITORY; },
      () => { f.options.env.GITHUB_REF = "refs/heads/release"; },
      () => { delete f.options.env.GITHUB_REF; },
      () => { f.options.env.GITHUB_SHA = "origin/main"; },
      () => { f.options.env.GITHUB_SHA = f.base.toUpperCase(); },
      () => { delete f.options.env.GITHUB_SHA; },
      () => { f.options.env.GITHUB_SHA = f.pin; },
      () => { event.repository.default_branch = "release"; },
      () => { delete event.repository.default_branch; },
      ...(eventName === "workflow_dispatch" ? [() => { event.ref = "release"; }, () => { delete event.ref; }] : []),
    ]) {
      const savedOptions = structuredClone(f.options);
      const savedEvent = structuredClone(event);
      mutate();
      f.write(".git/event.json", JSON.stringify(event));
      assert.throws(() => baseline.readOriginMainMiddlewareSources(f.dir, f.options), /SPLIT_BASE_UNAVAILABLE/);
      f.options.env = savedOptions.env;
      Object.assign(event, savedEvent);
    }

    const absent = "f".repeat(40);
    f.options.env.GITHUB_SHA = absent;
    f.write(".git/event.json", JSON.stringify(event));
    f.write(".git/refs/heads/topic", `${absent}\n`);
    assert.throws(() => baseline.readOriginMainMiddlewareSources(f.dir, f.options), /SPLIT_BASE_UNAVAILABLE/);
  });
}

test("local PR metadata selects upstream base and permits unpushed descendants only", (t) => {
  const f = fixture(t);
  const gh = path.join(f.dir, ".git/bin/gh");
  const metadata = head => {
    f.write(".git/bin/gh", `#!/bin/sh\n[ "$*" = 'pr view --json baseRefOid,headRefOid,url' ] || exit 1\nprintf '%s\\n' '${JSON.stringify({ baseRefOid: f.base, headRefOid: head, url: "https://github.com/upstream/project/pull/1" })}'\n`);
    chmodSync(gh, 0o755);
  };
  metadata(f.base);
  f.write("src/middleware.ts", "branch-controlled bytes\n");
  const head = f.commit();
  f.git("update-ref", "refs/remotes/origin/main", head);
  const options = { env: { GITHUB_ACTIONS: "false", PATH: `${path.dirname(gh)}:${process.env.PATH}` } };
  assert.deepEqual(baseline.readOriginMainMiddlewareSources(f.dir, options).files, MIDDLEWARE);
  f.git("checkout", "--orphan", "unrelated");
  f.write("unrelated.txt", "unrelated\n");
  metadata(f.commit());
  f.git("checkout", "topic");
  assert.throws(() => baseline.readOriginMainMiddlewareSources(f.dir, options), /SPLIT_BASE_UNAVAILABLE/);
  rmSync(gh);
  options.env.PATH = path.dirname(gh);
  assert.throws(() => baseline.readOriginMainMiddlewareSources(f.dir, options), /SPLIT_BASE_UNAVAILABLE/);
});

test("middleware batch validates blob contents, boundaries and requested paths", () => {
  const oid = "c1b0730e0133447badcfd47fd144e254807b06e1"; // Git blob for the single byte x.
  const entries = [{ name: "src/middleware.ts", oid }];
  const record = Buffer.from(`${oid} blob 1\nx\n`);
  assert.deepEqual(baseline.decodeBlobBatch(record, entries, "batch"), [{ name: "src/middleware.ts", source: "x" }]);
  for (const bad of [record.subarray(0, -1), Buffer.from(`${oid} blob 1\ny\n`), Buffer.from(`${oid} blob 999\nx\n`), Buffer.concat([record, record])]) {
    assert.throws(() => baseline.decodeBlobBatch(bad, entries, "batch"), /SPLIT_BASE_BATCH/);
  }
  assert.throws(() => baseline.decodeBlobBatch(Buffer.concat([record, record]), [...entries, ...entries], "batch"), /SPLIT_BASE_BATCH/);
  assert.throws(() => baseline.decodeBlobBatch(record, [{ name: "../escape.ts", oid }], "batch"), /SPLIT_BASE_PATH/);
});

test("branch Git replacements cannot replace the authoritative commit", (t) => {
  const f = fixture(t);
  f.write("src/middleware.ts", "replaced bytes\n");
  const replacement = f.commit();
  f.event();
  f.git("replace", f.base, replacement);
  assert.deepEqual(baseline.readOriginMainMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
});
