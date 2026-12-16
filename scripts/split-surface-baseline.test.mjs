/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import path from "node:path";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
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
  { name: "src/lib/middleware/empty.ts", source: "" },
  { name: "src/lib/middleware/nested/rules.ts", source: "export const rule = true;\n" },
  { name: "src/lib/middleware/routes.ts", source: "export const route = '/private';\n" },
];

// Register cleanup before initialization, so even a failed Git operation is covered.
function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "split-surface-baseline-"));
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
  const options = {};
  const provenance = { sha: pin, file: "src/monolith.ts", derive: dataSurface };
  return { dir, git, write, commit, base, pin, frozen, options, provenance };
}

test("disposable repositories stay outside the repository status and glob surface", (t) => {
  const repositoryRoot = process.cwd();
  const status = execFileSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], { cwd: repositoryRoot, encoding: "utf8" });
  const f = fixture(t);
  const relative = path.relative(repositoryRoot, f.dir);
  assert.ok(relative === ".." || relative.startsWith(`..${path.sep}`), `${f.dir} must be outside ${repositoryRoot}`);
  assert.equal(execFileSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], { cwd: repositoryRoot, encoding: "utf8" }), status);
  const visible = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: repositoryRoot, encoding: "utf8" })
    .split("\n").filter(Boolean).map(name => path.resolve(repositoryRoot, name));
  assert.ok(!visible.some(name => name === f.dir || name.startsWith(`${f.dir}${path.sep}`)));
});

for (const fixturePath of FIXTURES) {
  test(`${fixturePath} is compared with the local baseline (no independent tamper resistance)`, (t) => {
    const f = fixture(t);
    const anchored = baseline.loadLocalExportSurface(f.dir, fixturePath, f.provenance, f.options);
    assert.equal(anchored.bytes, JSON.stringify(f.frozen));
    assert.deepEqual(anchored.surface, SURFACE);
    assert.match(anchored.source, new RegExp(f.base));
  });
  test(`${fixturePath} cannot replace the selected local baseline`, (t) => {
    const f = fixture(t);
    const changed = { ...f.frozen, all: ["other", "Shape"], values: ["other"] };
    f.write(fixturePath, JSON.stringify(changed));
    f.write("src/monolith.ts", "export function other() {}\nexport type Shape = string;\n");
    f.commit();
    assert.throws(() => baseline.loadLocalExportSurface(f.dir, fixturePath, f.provenance, f.options), /differs byte-for-byte/);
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
      const provenance = { ...f.provenance, derive: fixturePath.includes("install-updates") ? installSurface : dataSurface };
      assert.throws(() => baseline.loadLocalExportSurface(f.dir, fixturePath, provenance, f.options), /SPLIT_PROVENANCE/);
    });
  }
}

test("middleware baseline recursively includes exact local object bytes and paths", (t) => {
  const f = fixture(t);
  const actual = baseline.readLocalBaselineMiddlewareSources(f.dir, f.options);
  assert.deepEqual(actual.files, MIDDLEWARE);
  assert.ok(actual.sources.every(source => source.includes(f.base)));
});

test("a working-tree middleware addition cannot replace the selected local baseline", (t) => {
  const f = fixture(t);
  f.write("src/lib/middleware/untracked.ts", "import 'forbidden';\n");
  assert.match(f.git("status", "--porcelain"), /\?\? src\/lib\/middleware\/untracked.ts/);
  f.write("src/middleware.ts", "export const route = '/changed';\n");
  rmSync(path.join(f.dir, "src/lib/middleware/routes.ts"));
  assert.deepEqual(baseline.readLocalBaselineMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
  f.commit();
  assert.deepEqual(baseline.readLocalBaselineMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
});

for (const layout of ["non-main base", "fork-style remote layout", "shallow checkout"]) {
  test(`explicit local baseline supports ${layout}`, (t) => {
    const f = fixture(t);
    f.write("src/middleware.ts", "wrong origin/main\n");
    const wrong = f.commit();
    f.git("update-ref", "refs/remotes/origin/main", wrong);
    f.options.baseSha = f.base;
    if (layout === "fork-style remote layout") {
      f.git("remote", "add", "origin", "https://example.invalid/fork/project.git");
      f.git("remote", "add", "upstream", "https://example.invalid/upstream/project.git");
      f.git("update-ref", "refs/remotes/upstream/release", f.base);
    }
    if (layout === "shallow checkout") {
      f.write(".git/shallow", `${f.base}\n`);
      assert.equal(f.git("rev-parse", "--is-shallow-repository"), "true");
    }
    assert.deepEqual(baseline.readLocalBaselineMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
  });
}

test("export-surface validation fails closed on duplicates and partition drift", () => {
  assert.deepEqual(baseline.validateExportSurface(SURFACE, "fixture"), SURFACE);
  assert.throws(() => baseline.validateExportSurface({ all: ["value", "value"], values: ["value"], types: ["Shape"] }, "fixture"), /export surface all contains a duplicate name/);
  assert.throws(() => baseline.validateExportSurface({ all: ["value", "Shape"], values: ["value"], types: ["Other"] }, "fixture"), /export surface partition drifted/);
});

test("local read failures have bounded diagnostics", (t) => {
  const f = fixture(t);
  assert.throws(() => baseline.readLocalBaselineFile(f.dir, "missing.json", f.options), /SPLIT_BASE_MISSING/);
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
    assert.throws(() => baseline.decodeBlobBatch(Buffer.from(output), entries, "fixture batch"), /SPLIT_BASE_(MALFORMED|MISSING|IDENTITY|TYPE)/);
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
      assert.throws(() => baseline.loadLocalExportSurface(f.dir, fixturePath, { ...f.provenance, derive: () => changed }, f.options), /SPLIT_PROVENANCE/);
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
  assert.deepEqual(baseline.readLocalBaselineMiddlewareSources(clone, f.options).files, MIDDLEWARE);
  assert.throws(() => baseline.loadLocalExportSurface(clone, FIXTURES[0], f.provenance, f.options), /SPLIT_BASE_MISSING/);
  git("fetch", "--depth", "1", "origin", f.pin);
  assert.deepEqual(baseline.loadLocalExportSurface(clone, FIXTURES[0], f.provenance, f.options).surface, SURFACE);
});

test("middleware batch validates blob contents, boundaries and requested paths", () => {
  const oid = "c1b0730e0133447badcfd47fd144e254807b06e1"; // Git blob for the single byte x.
  const entries = [{ name: "src/middleware.ts", oid }];
  const record = Buffer.from(`${oid} blob 1\nx\n`);
  assert.deepEqual(baseline.decodeBlobBatch(record, entries, "batch"), [{ name: "src/middleware.ts", source: "x" }]);
  for (const bad of [record.subarray(0, -1), Buffer.from(`${oid} blob 1\ny\n`), Buffer.from(`${oid} blob 999\nx\n`), Buffer.concat([record, record])]) {
    assert.throws(() => baseline.decodeBlobBatch(bad, entries, "batch"), /SPLIT_BASE_(MALFORMED|MISSING|IDENTITY|TYPE)/);
  }
  assert.throws(() => baseline.decodeBlobBatch(Buffer.concat([record, record]), [...entries, ...entries], "batch"), /SPLIT_BASE_(MALFORMED|MISSING|IDENTITY|TYPE)/);
  assert.throws(() => baseline.decodeBlobBatch(record, [{ name: "../escape.ts", oid }], "batch"), /SPLIT_BASE_PATH/);
});

test("branch Git replacements cannot replace the selected local commit", (t) => {
  const f = fixture(t);
  f.write("src/middleware.ts", "replaced bytes\n");
  const replacement = f.commit();
  f.git("replace", f.base, replacement);
  assert.deepEqual(baseline.readLocalBaselineMiddlewareSources(f.dir, f.options).files, MIDDLEWARE);
});

// These PR-controlled tests are local regression checks, not independent tamper resistance.
for (const branch of ["main", "fresh-pre-pr", "topic"]) {
  test(`local baseline works offline without gh, authentication or an open PR on ${branch}`, (t) => {
    const f = fixture(t);
    if (branch === "main") f.git("checkout", "main");
    if (branch === "fresh-pre-pr") f.git("checkout", "-b", branch);
    const bin = path.join(f.dir, ".git/bin");
    mkdirSync(bin);
    symlinkSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), path.join(bin, "git"));
    const options = { env: { PATH: bin, GH_TOKEN: "", GITHUB_TOKEN: "", GITHUB_ACTIONS: "true", GITHUB_EVENT_PATH: "/absent" } };
    assert.deepEqual(baseline.readLocalBaselineMiddlewareSources(f.dir, options).files, MIDDLEWARE);
    assert.deepEqual(baseline.loadLocalExportSurface(f.dir, FIXTURES[0], f.provenance, options).surface, SURFACE);
    assert.match(baseline.resolveLocalBaseline(f.dir, options).source, /PR-controlled local regression check; no independent tamper resistance/);
  });
}

test("local baseline is resolved once per process and remains pinned when its ref changes", (t) => {
  const f = fixture(t);
  assert.equal(baseline.resolveLocalBaseline(f.dir).sha, f.base);
  f.git("update-ref", "refs/remotes/origin/main", f.pin);
  assert.equal(baseline.resolveLocalBaseline(f.dir).sha, f.base);
  assert.deepEqual(baseline.readLocalBaselineMiddlewareSources(f.dir).files, MIDDLEWARE);
});

for (const fault of ["missing baseline", "missing object", "ambiguous input", "wrong type", "tool failure"]) {
  test(`local baseline fails closed with a privacy-safe diagnostic: ${fault}`, (t) => {
    const f = fixture(t);
    let code;
    if (fault === "missing baseline") { f.git("update-ref", "-d", "refs/remotes/origin/main"); code = "MISSING"; }
    if (fault === "missing object") { f.options.baseSha = "f".repeat(40); code = "MISSING"; }
    if (fault === "ambiguous input") { f.options.baseSha = "private-path/HEAD~1"; code = "INPUT"; }
    if (fault === "wrong type") { f.options.baseSha = f.git("rev-parse", `${f.base}:src/middleware.ts`); code = "TYPE"; }
    if (fault === "tool failure") { f.options.env = { PATH: "/absent-private-path" }; code = "TOOL"; }
    assert.throws(() => baseline.resolveLocalBaseline(f.dir, f.options), error => {
      assert.match(error.message, new RegExp(`^SPLIT_BASE_${code}:`));
      assert.doesNotMatch(error.message, /private-path|original|fixture@example/);
      assert.match(error.message, /no independent tamper resistance/);
      return true;
    });
  });
}

function corruptLooseObject(f, oid, type, content) {
  const target = path.join(f.dir, ".git/objects", oid.slice(0, 2), oid.slice(2));
  rmSync(target);
  writeFileSync(target, deflateSync(Buffer.concat([Buffer.from(`${type} ${Buffer.byteLength(content)}\0`), Buffer.from(content)])));
}
for (const kind of ["blob", "commit", "tree"]) {
  test(`hash-mismatched loose ${kind} fails closed before its contents are used`, (t) => {
    const f = fixture(t);
    const oid = kind === "commit" ? f.base : f.git("rev-parse", `${f.base}:${kind === "tree" ? "src/lib/middleware" : "src/middleware.ts"}`);
    const bytes = execFileSync("git", ["cat-file", kind, oid], { cwd: f.dir });
    const changed = Buffer.from(bytes);
    changed[changed.length - 2] ^= 1;
    corruptLooseObject(f, oid, kind, changed);
    assert.throws(() => baseline.readLocalBaselineMiddlewareSources(f.dir), /SPLIT_BASE_IDENTITY/);
  });
}

for (const kind of ["symlink", "tree", "gitlink"]) {
  test(`middleware rejects a ${kind} where a TypeScript blob is required`, (t) => {
    const f = fixture(t);
    const name = "src/lib/middleware/wrong.ts";
    if (kind === "symlink") symlinkSync("routes.ts", path.join(f.dir, name));
    if (kind === "tree") f.write(`${name}/child.ts`, "export const child = true;\n");
    if (kind === "gitlink") f.git("update-index", "--add", "--cacheinfo", `160000,${f.pin},${name}`);
    if (kind === "gitlink") { f.git("commit", "-m", "fixture gitlink"); f.options.baseSha = f.git("rev-parse", "HEAD"); }
    else f.options.baseSha = f.commit();
    assert.throws(() => baseline.readLocalBaselineMiddlewareSources(f.dir, f.options), /SPLIT_BASE_TYPE/);
  });
}

test("nested-source omission is detected by an exact independent inventory assertion", (t) => {
  const f = fixture(t);
  const files = baseline.readLocalBaselineMiddlewareSources(f.dir).files;
  assert.deepEqual(files, MIDDLEWARE);
  assert.throws(() => assert.deepEqual(files.filter(file => !file.name.includes("/nested/")), MIDDLEWARE));
});

test("zero-byte modules are valid but each independent malformed batch mutation fails", () => {
  const name = "src/lib/middleware/empty.ts";
  const oid = createHash("sha1").update("blob 0\0").digest("hex");
  const entries = [{ name, oid }];
  const record = `${oid} blob 0\n\n`;
  assert.deepEqual(baseline.decodeBlobBatch(Buffer.from(record), entries), [{ name, source: "" }]);
  for (const [output, code] of [
    [record.replace("blob 0", "blob -1"), "MALFORMED"],
    [record.replace("blob 0", "blob 01"), "MALFORMED"],
    [record.replace("blob 0", "tree 0"), "TYPE"],
    [record.replace("blob 0", "blob 999999999"), "SIZE"],
    [record.slice(0, -1), "MALFORMED"],
    [record + record, "MALFORMED"],
    [record.replace(oid, "a".repeat(40)), "IDENTITY"],
  ]) assert.throws(() => baseline.decodeBlobBatch(Buffer.from(output), entries), new RegExp(`SPLIT_BASE_${code}`));
});

test("missing baseline content never falls back to a working-tree shadow", (t) => {
  const f = fixture(t);
  f.write("shadow.ts", "throw new Error('must never execute');\n");
  assert.throws(() => baseline.readLocalBaselineFile(f.dir, "shadow.ts"), /SPLIT_BASE_MISSING/);
});

function storeObject(f, type, content) {
  const bytes = Buffer.concat([Buffer.from(`${type} ${Buffer.byteLength(content)}\0`), Buffer.from(content)]);
  const oid = createHash("sha1").update(bytes).digest("hex");
  const folder = `.git/objects/${oid.slice(0, 2)}`;
  mkdirSync(path.join(f.dir, folder), { recursive: true });
  writeFileSync(path.join(f.dir, folder, oid.slice(2)), deflateSync(bytes));
  return oid;
}
function selectTree(f, tree) {
  f.options.baseSha = storeObject(f, "commit", `tree ${tree}\n\nlocal fixture\n`);
}

for (const kind of ["blob", "commit"]) {
  test(`pinned monolith ${kind} identity is verified before deriving its inventory`, (t) => {
    const f = fixture(t);
    const oid = kind === "commit" ? f.pin : f.git("rev-parse", `${f.pin}:src/monolith.ts`);
    corruptLooseObject(f, oid, kind, kind === "commit" ? `tree ${f.git("rev-parse", `${f.base}^{tree}`)}\n\nchanged\n` : MONOLITH + "// changed\n");
    assert.throws(() => baseline.loadLocalExportSurface(f.dir, FIXTURES[0], f.provenance), /SPLIT_BASE_IDENTITY/);
  });
}

for (const fault of ["object bytes", "entry count", "depth", "duplicate tree entry", "truncated tree", "tree object type", "missing blob", "malformed commit"]) {
  test(`bounded local object graph rejects ${fault}`, (t) => {
    const f = fixture(t);
    const blob = f.git("rev-parse", `${f.base}:src/middleware.ts`);
    const entry = (name, oid = blob) => Buffer.concat([Buffer.from(`100644 ${name}\0`), Buffer.from(oid, "hex")]);
    let code = "SIZE";
    if (fault === "object bytes") selectTree(f, storeObject(f, "tree", Buffer.alloc(4 * 1024 * 1024 + 1)));
    if (fault === "entry count") selectTree(f, storeObject(f, "tree", Buffer.concat(Array.from({ length: 4097 }, (_, i) => entry(`entry-${i}`)))));
    if (fault === "depth") { f.write(`src/lib/middleware/${"nested/".repeat(34)}rule.ts`, ""); f.options.baseSha = f.commit(); }
    if (fault === "duplicate tree entry") { selectTree(f, storeObject(f, "tree", Buffer.concat([entry("src"), entry("src")]))); code = "MALFORMED"; }
    if (fault === "truncated tree") { selectTree(f, storeObject(f, "tree", entry("src").subarray(0, -1))); code = "MALFORMED"; }
    if (fault === "tree object type") { selectTree(f, blob); code = "TYPE"; }
    if (fault === "missing blob") { rmSync(path.join(f.dir, ".git/objects", blob.slice(0, 2), blob.slice(2))); code = "MISSING"; }
    if (fault === "malformed commit") { f.options.baseSha = storeObject(f, "commit", "tree invalid\n\nmessage\n"); code = "MALFORMED"; }
    assert.throws(() => baseline.readLocalBaselineMiddlewareSources(f.dir, f.options), new RegExp(`SPLIT_BASE_${code}`));
  });
}

test("a similarly named local ref cannot substitute for missing origin/main", (t) => {
  const f = fixture(t);
  f.git("update-ref", "-d", "refs/remotes/origin/main");
  f.git("update-ref", "refs/remotes/origin/main/other", f.base);
  assert.throws(() => baseline.resolveLocalBaseline(f.dir), /SPLIT_BASE_INPUT/);
});

for (const mutation of ["omit nested sources", "skip object hash verification"]) {
  test(`local assertions kill the helper mutation: ${mutation}`, (t) => {
    const f = fixture(t);
    const original = readFileSync("scripts/lib/split-surface-baseline.mjs", "utf8");
    const changed = mutation === "omit nested sources"
      ? original.replace("walk(entry.oid, name, depth + 1)", "void 0")
      : original.replace('if (createHash("sha1").update(`${type} ${size}\\0`).update(bytes).digest("hex") !== oid) fail("IDENTITY");', "// mutation: hash check removed");
    assert.notEqual(changed, original, "the intended mutation must actually change the helper");
    if (mutation === "skip object hash verification") {
      const oid = f.git("rev-parse", `${f.base}:src/middleware.ts`);
      corruptLooseObject(f, oid, "blob", "export const different = true;\n");
    }
    const file = ".git/mutated-helper.mjs";
    f.write(file, changed);
    const check = mutation === "omit nested sources"
      ? "assert.deepEqual(helper.readLocalBaselineMiddlewareSources(process.cwd()).files, JSON.parse(process.argv[1]));"
      : "assert.throws(() => helper.readLocalBaselineMiddlewareSources(process.cwd()), /SPLIT_BASE_IDENTITY/);";
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `import assert from 'node:assert/strict'; import * as helper from './${file}'; ${check}`, JSON.stringify(MIDDLEWARE)], {
      cwd: f.dir, encoding: "utf8", timeout: 30_000, maxBuffer: 1024 * 1024,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /AssertionError/);
  });
}

for (const value of [null, [], false, "text", 17]) {
  test(`local fixture rejects non-object JSON with a bounded diagnostic: ${JSON.stringify(value)}`, (t) => {
    const f = fixture(t);
    f.write(FIXTURES[0], JSON.stringify(value));
    f.git("update-ref", "refs/remotes/origin/main", f.commit());
    assert.throws(() => baseline.loadLocalExportSurface(f.dir, FIXTURES[0], f.provenance), /SPLIT_BASE_MALFORMED: PR-controlled local regression check; no independent tamper resistance/);
  });
}
