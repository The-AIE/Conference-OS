/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";

import {
  ARCHIVE_DATA_MANIFEST_PATH,
  analyzeArchiveDataMarker,
  detectArchiveNonRegularEntries,
  parseQualityMetadata,
  pathsFromDiffNameStatus,
  resolveArchiveDataTriggerPaths,
} from "./agent-quality-sensors-lib.mjs";

const CLI = fileURLToPath(new URL("./agent-archive-data.mjs", import.meta.url));
const SENSOR_WORKFLOW = fileURLToPath(
  new URL("../.github/workflows/agent-quality-sensors.yml", import.meta.url)
);
const REPOSITORY = "The-AIE/conference-os";
const SPEAKERS = "prisma/seed-data/speakers-2026.json";
const SESSIONS = "prisma/seed-data/sessions-2026.json";
const UNLISTED = "prisma/seed-data/never-listed.json";
const UNRELATED = "src/lib/event-identity.ts";
const NEW_ARCHIVE = "prisma/seed-data/speakers-2027.json";
const VALID_MARKER = "- Archive-data: intentional #1576";

const fixtureDirs = [];

after(() => {
  for (const dir of fixtureDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeTree(root, files) {
  for (const [relative, body] of Object.entries(files)) {
    const abs = join(root, relative);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
}

function manifestJson(paths, extra = {}) {
  return `${JSON.stringify({ description: "test archive", paths, ...extra }, null, 2)}\n`;
}

function speakersJson(label) {
  return `${JSON.stringify([{ name: label, company: "Anthropic" }], null, 2)}\n`;
}

/**
 * Two-commit fixture repo. Tests go through this + the real resolver + the
 * CLI's analyzer composition; they do not inject a hand-built triggerPaths.
 *
 * @param {Record<string, string>} baseFiles
 * @param {Record<string, string>} headFiles
 */
function createArchiveFixture(baseFiles, headFiles) {
  const dir = mkdtempSync(join(tmpdir(), "archive-data-"));
  fixtureDirs.push(dir);
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "archive-data@example.com"]);
  git(dir, ["config", "user.name", "Archive Data"]);
  git(dir, ["config", "commit.gpgsign", "false"]);

  writeTree(dir, baseFiles);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]);

  writeTree(dir, headFiles);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "head", "--allow-empty"]);
  const head = git(dir, ["rev-parse", "HEAD"]);

  return { dir, base, head };
}

function changedFiles(dir, base, head) {
  const output = execFileSync(
    "git",
    ["diff", "--name-status", "-M", "-z", "--end-of-options", base, head],
    { cwd: dir, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
  );
  return pathsFromDiffNameStatus(output);
}

/**
 * The composition the CLI runs: resolve trigger paths from the manifest at
 * both revisions, then analyze the real git diff against that set.
 */
function evaluateArchiveData({ dir, base, head, body = "" }) {
  const triggerPaths = resolveArchiveDataTriggerPaths(base, head, {
    cwd: dir,
  });
  const files = changedFiles(dir, base, head);
  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir, changedFiles: files }
  );
  return analyzeArchiveDataMarker({
    changedFiles: files,
    triggerPaths,
    metadata: parseQualityMetadata(body, REPOSITORY),
    nonRegularEntries,
  });
}

function initArchiveRepo() {
  const dir = mkdtempSync(join(tmpdir(), "archive-data-"));
  fixtureDirs.push(dir);
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "archive-data@example.com"]);
  git(dir, ["config", "user.name", "Archive Data"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  return dir;
}

function commitTree(dir, message) {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", message, "--allow-empty"]);
  return git(dir, ["rev-parse", "HEAD"]);
}

function lsTreeEntry(dir, revision, path) {
  const out = git(dir, ["ls-tree", revision, "--", path]);
  const tab = out.indexOf("\t");
  const meta = (tab === -1 ? out : out.slice(0, tab)).trim();
  const [mode, , oid] = meta.split(/\s+/);
  return { mode, oid };
}

function symlinkArchivePath(dir, archivePath, targetName) {
  mkdirSync(dirname(join(dir, archivePath)), { recursive: true });
  symlinkSync(targetName, join(dir, archivePath));
}

function runCli({ dir, base, head, body = "" }) {
  const eventPath = join(dir, "github-event.json");
  writeFileSync(
    eventPath,
    `${JSON.stringify({
      pull_request: {
        base: { sha: base },
        head: { sha: head },
        body,
      },
      repository: { full_name: REPOSITORY },
    })}\n`
  );
  return spawnSync(
    process.execPath,
    [CLI, "--base", base, "--head", head, "--event", eventPath],
    { cwd: dir, encoding: "utf8" }
  );
}

function case1Fixture() {
  const manifest = manifestJson([SPEAKERS, SESSIONS]);
  return createArchiveFixture(
    {
      [ARCHIVE_DATA_MANIFEST_PATH]: manifest,
      [SPEAKERS]: speakersJson("Alice"),
      [SESSIONS]: `${JSON.stringify([{ title: "Talk" }], null, 2)}\n`,
    },
    {
      [SPEAKERS]: speakersJson("Invented Speaker"),
    }
  );
}

test("archive path changed, manifest untouched, no marker blocks and names the path", () => {
  const fixture = case1Fixture();
  const triggerPaths = resolveArchiveDataTriggerPaths(
    fixture.base,
    fixture.head,
    { cwd: fixture.dir }
  );
  assert.equal(
    triggerPaths.includes(SPEAKERS),
    true,
    "resolver must include the listed archive path from an unchanged manifest, not just the manifest itself"
  );
  assert.equal(triggerPaths.includes(ARCHIVE_DATA_MANIFEST_PATH), true);
  assert.deepEqual(changedFiles(fixture.dir, fixture.base, fixture.head), [
    SPEAKERS,
  ]);

  const result = evaluateArchiveData({ ...fixture, body: "" });
  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /prisma\/seed-data\/speakers-2026\.json/);
  assert.match(
    result.blockers.join("\n"),
    /Archive-data: intentional #<issue>/
  );

  const cli = runCli({ ...fixture, body: "" });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /prisma\/seed-data\/speakers-2026\.json/);
  assert.match(cli.stdout, /Archive-data claim: FAIL/);
});

test("manifest itself changed, no listed path changed, no marker blocks and names the manifest", () => {
  const manifestBase = manifestJson([SPEAKERS], {
    digests: { [SPEAKERS]: "aaa" },
  });
  const manifestHead = manifestJson([SPEAKERS], {
    digests: { [SPEAKERS]: "bbb" },
  });
  const fixture = createArchiveFixture(
    {
      [ARCHIVE_DATA_MANIFEST_PATH]: manifestBase,
      [SPEAKERS]: speakersJson("Alice"),
    },
    {
      [ARCHIVE_DATA_MANIFEST_PATH]: manifestHead,
    }
  );

  assert.deepEqual(changedFiles(fixture.dir, fixture.base, fixture.head), [
    ARCHIVE_DATA_MANIFEST_PATH,
  ]);

  const result = evaluateArchiveData({ ...fixture, body: "" });
  assert.equal(result.passed, false);
  assert.match(
    result.blockers.join("\n"),
    /src\/lib\/seed-real-content-manifest\.json/
  );

  const cli = runCli({ ...fixture, body: "" });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /src\/lib\/seed-real-content-manifest\.json/);
});

test("archive path changed with a valid Archive-data marker passes", () => {
  const fixture = case1Fixture();
  const result = evaluateArchiveData({ ...fixture, body: VALID_MARKER });
  assert.equal(result.passed, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.notices.length, 1);
  assert.match(result.notices.join("\n"), /#1576/);
  assert.match(
    result.notices.join("\n"),
    /does not itself prove content is real/
  );

  const cli = runCli({ ...fixture, body: VALID_MARKER });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /Archive-data claim: PASS/);
});

test("unrelated changed file does not require an Archive-data marker", () => {
  const manifest = manifestJson([SPEAKERS]);
  const fixture = createArchiveFixture(
    {
      [ARCHIVE_DATA_MANIFEST_PATH]: manifest,
      [SPEAKERS]: speakersJson("Alice"),
      [UNLISTED]: `${JSON.stringify([{ name: "Fixture" }], null, 2)}\n`,
      [UNRELATED]: "export const n = 1;\n",
    },
    {
      [UNRELATED]: "export const n = 2;\n",
      [UNLISTED]: `${JSON.stringify([{ name: "Still unlisted" }], null, 2)}\n`,
    }
  );

  const triggerPaths = resolveArchiveDataTriggerPaths(
    fixture.base,
    fixture.head,
    { cwd: fixture.dir }
  );
  assert.equal(triggerPaths.includes(UNRELATED), false);
  assert.equal(triggerPaths.includes(UNLISTED), false);

  const result = evaluateArchiveData({ ...fixture, body: "" });
  assert.equal(result.passed, true);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.notices, []);
  assert.deepEqual(result.archiveFiles, []);

  const cli = runCli({ ...fixture, body: "" });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /Archive-data claim: PASS/);
});

test("path added to head manifest and added in the same diff is caught via the head-side union", () => {
  const fixture = createArchiveFixture(
    {
      [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
      [SPEAKERS]: speakersJson("Alice"),
    },
    {
      [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS, NEW_ARCHIVE]),
      [NEW_ARCHIVE]: speakersJson("Brand New"),
    }
  );

  const triggerPaths = resolveArchiveDataTriggerPaths(
    fixture.base,
    fixture.head,
    { cwd: fixture.dir }
  );
  assert.equal(
    triggerPaths.includes(NEW_ARCHIVE),
    true,
    "head-side union must include a path that exists only in head's manifest"
  );

  const changed = changedFiles(fixture.dir, fixture.base, fixture.head);
  assert.equal(changed.includes(NEW_ARCHIVE), true);

  const result = evaluateArchiveData({ ...fixture, body: "" });
  assert.equal(result.passed, false);
  assert.match(
    result.blockers.join("\n"),
    /prisma\/seed-data\/speakers-2027\.json/
  );

  const cli = runCli({ ...fixture, body: "" });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /prisma\/seed-data\/speakers-2027\.json/);
});

test("Archive-data marker accepts a repository issue URL", () => {
  const fixture = case1Fixture();
  const body = `- Archive-data: intentional https://github.com/${REPOSITORY}/issues/1576`;
  const result = evaluateArchiveData({ ...fixture, body });
  assert.equal(result.passed, true);
  assert.match(result.notices.join("\n"), /#1576/);
});

test("present but invalid Archive-data marker still blocks", () => {
  const fixture = case1Fixture();
  const result = evaluateArchiveData({
    ...fixture,
    body: "- Archive-data: yes please",
  });
  assert.equal(result.passed, false);
  assert.match(
    result.blockers.join("\n"),
    /must exactly match "intentional #123"/
  );
});

test("missing manifest at both revisions still triggers on the manifest path itself", () => {
  const fixture = createArchiveFixture(
    {
      [UNRELATED]: "export const n = 1;\n",
    },
    {
      [ARCHIVE_DATA_MANIFEST_PATH]: "{not json",
    }
  );

  const triggerPaths = resolveArchiveDataTriggerPaths(
    fixture.base,
    fixture.head,
    { cwd: fixture.dir }
  );
  assert.deepEqual(triggerPaths, [ARCHIVE_DATA_MANIFEST_PATH]);

  const result = evaluateArchiveData({ ...fixture, body: "" });
  assert.equal(result.passed, false);
  assert.match(
    result.blockers.join("\n"),
    /src\/lib\/seed-real-content-manifest\.json/
  );
});

test("a symlinked archive path is rejected as non-regular, independent of the marker", () => {
  const dir = mkdtempSync(join(tmpdir(), "archive-data-"));
  fixtureDirs.push(dir);
  const target = "prisma/seed-data/speakers-2026-real.json";
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "archive-data@example.com"]);
  git(dir, ["config", "user.name", "Archive Data"]);
  git(dir, ["config", "commit.gpgsign", "false"]);

  writeTree(dir, {
    [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
    [target]: speakersJson("Alice"),
  });
  mkdirSync(dirname(join(dir, SPEAKERS)), { recursive: true });
  symlinkSync("speakers-2026-real.json", join(dir, SPEAKERS));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]);

  writeTree(dir, { [target]: speakersJson("Invented Speaker") });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "head", "--allow-empty"]);
  const head = git(dir, ["rev-parse", "HEAD"]);

  const fixture = { dir, base, head };
  const changed = changedFiles(dir, base, head);
  assert.deepEqual(
    changed,
    [target],
    "the diff must report the symlink's target, not the symlink itself"
  );

  const triggerPaths = resolveArchiveDataTriggerPaths(base, head, {
    cwd: dir,
  });
  assert.equal(
    triggerPaths.includes(SPEAKERS),
    true,
    "the manifest still lists the symlink path as a trigger path"
  );
  assert.equal(
    triggerPaths.includes(target),
    false,
    "the symlink target is not itself a manifest-listed path"
  );

  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir }
  );
  assert.deepEqual(nonRegularEntries, [SPEAKERS]);

  const resultNoMarker = evaluateArchiveData({ ...fixture, body: "" });
  assert.equal(resultNoMarker.passed, false);
  assert.match(resultNoMarker.blockers.join("\n"), /not regular files/);
  assert.match(resultNoMarker.blockers.join("\n"), new RegExp(SPEAKERS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const resultWithMarker = evaluateArchiveData({
    ...fixture,
    body: VALID_MARKER,
  });
  assert.equal(
    resultWithMarker.passed,
    false,
    "a valid Archive-data marker must not satisfy a non-regular trigger path"
  );
  assert.match(resultWithMarker.blockers.join("\n"), /not regular files/);
});

test("a symlinked manifest is rejected as non-regular", () => {
  const dir = mkdtempSync(join(tmpdir(), "archive-data-"));
  fixtureDirs.push(dir);
  const manifestTarget = "src/lib/seed-real-content-manifest-real.json";
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "archive-data@example.com"]);
  git(dir, ["config", "user.name", "Archive Data"]);
  git(dir, ["config", "commit.gpgsign", "false"]);

  writeTree(dir, {
    [manifestTarget]: manifestJson([SPEAKERS]),
    [SPEAKERS]: speakersJson("Alice"),
  });
  mkdirSync(dirname(join(dir, ARCHIVE_DATA_MANIFEST_PATH)), {
    recursive: true,
  });
  symlinkSync(
    "seed-real-content-manifest-real.json",
    join(dir, ARCHIVE_DATA_MANIFEST_PATH)
  );
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]);

  writeTree(dir, { [SPEAKERS]: speakersJson("Invented Speaker") });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "head", "--allow-empty"]);
  const head = git(dir, ["rev-parse", "HEAD"]);

  const fixture = { dir, base, head };
  const triggerPaths = resolveArchiveDataTriggerPaths(base, head, {
    cwd: dir,
  });
  assert.deepEqual(
    triggerPaths,
    [ARCHIVE_DATA_MANIFEST_PATH],
    "a symlinked manifest cannot be parsed for listed paths, so only the manifest path itself is a trigger"
  );

  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir }
  );
  assert.deepEqual(nonRegularEntries, [ARCHIVE_DATA_MANIFEST_PATH]);

  const result = evaluateArchiveData({ ...fixture, body: VALID_MARKER });
  assert.equal(result.passed, false);
  assert.match(result.blockers.join("\n"), /not regular files/);
  assert.match(
    result.blockers.join("\n"),
    /seed-real-content-manifest\.json/
  );
});

test("unrelated PR with a pre-existing untouched non-manifest symlink is not flagged", () => {
  const dir = initArchiveRepo();
  const target = "prisma/seed-data/speakers-2026-real.json";
  writeTree(dir, {
    [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
    [target]: speakersJson("Alice"),
    [UNRELATED]: "export const n = 1;\n",
  });
  symlinkArchivePath(dir, SPEAKERS, "speakers-2026-real.json");
  const base = commitTree(dir, "base");
  writeTree(dir, { [UNRELATED]: "export const n = 2;\n" });
  const head = commitTree(dir, "head");

  const files = changedFiles(dir, base, head);
  assert.deepEqual(files, [UNRELATED]);
  assert.equal(files.includes(target), false);

  const triggerPaths = resolveArchiveDataTriggerPaths(base, head, {
    cwd: dir,
  });
  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir, changedFiles: files }
  );
  assert.deepEqual(nonRegularEntries, []);

  const result = evaluateArchiveData({ dir, base, head, body: "" });
  assert.equal(result.passed, true);
  assert.deepEqual(result.blockers, []);
});

test("remediation replacing a non-manifest symlink with a regular file passes with a valid marker", () => {
  const dir = initArchiveRepo();
  const target = "prisma/seed-data/speakers-2026-real.json";
  writeTree(dir, {
    [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
    [target]: speakersJson("Alice"),
  });
  symlinkArchivePath(dir, SPEAKERS, "speakers-2026-real.json");
  const base = commitTree(dir, "base");
  rmSync(join(dir, SPEAKERS));
  writeFileSync(join(dir, SPEAKERS), speakersJson("Alice"));
  const head = commitTree(dir, "head");

  const triggerPaths = resolveArchiveDataTriggerPaths(base, head, {
    cwd: dir,
  });
  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir }
  );
  assert.equal(
    nonRegularEntries.includes(SPEAKERS),
    false,
    "regular-at-head path must be excluded by the candidate precondition, not satisfied by a marker"
  );

  const result = evaluateArchiveData({
    dir,
    base,
    head,
    body: VALID_MARKER,
  });
  assert.equal(result.passed, true);
  assert.deepEqual(result.blockers, []);
});

test("remediation replacing a non-manifest symlink with a regular file still requires the ordinary Archive-data marker", () => {
  const dir = initArchiveRepo();
  const target = "prisma/seed-data/speakers-2026-real.json";
  writeTree(dir, {
    [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
    [target]: speakersJson("Alice"),
  });
  symlinkArchivePath(dir, SPEAKERS, "speakers-2026-real.json");
  const base = commitTree(dir, "base");
  rmSync(join(dir, SPEAKERS));
  writeFileSync(join(dir, SPEAKERS), speakersJson("Alice"));
  const head = commitTree(dir, "head");

  const result = evaluateArchiveData({ dir, base, head, body: "" });
  assert.equal(result.passed, false);
  assert.match(
    result.blockers.join("\n"),
    /Archive-data: intentional #<issue>/
  );
  assert.equal(
    result.blockers.join("\n").includes("not regular files"),
    false,
    "remediation must go through the ordinary marker path, not the non-regular blocker"
  );
});

test("Attack-1-shaped input through runCli fails and names the symlink as not regular", () => {
  const dir = initArchiveRepo();
  const target = "prisma/seed-data/speakers-2026-real.json";
  writeTree(dir, {
    [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
    [target]: speakersJson("Alice"),
  });
  symlinkArchivePath(dir, SPEAKERS, "speakers-2026-real.json");
  const base = commitTree(dir, "base");
  writeTree(dir, { [target]: speakersJson("Invented Speaker") });
  const head = commitTree(dir, "head");

  const files = changedFiles(dir, base, head);
  assert.deepEqual(
    files,
    [target],
    "the diff must report the symlink's target, not the symlink itself"
  );

  const cli = runCli({ dir, base, head, body: "" });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /not regular files/);
  assert.equal(cli.stderr.includes(SPEAKERS), true);
});

test("newly introduced non-manifest symlink is flagged via mode/oid diff even when its target is unchanged", () => {
  const dir = initArchiveRepo();
  const target = "prisma/seed-data/speakers-2026-real.json";
  writeTree(dir, {
    [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
    [SPEAKERS]: speakersJson("Alice"),
    [target]: speakersJson("Target"),
  });
  const base = commitTree(dir, "base");
  rmSync(join(dir, SPEAKERS));
  symlinkArchivePath(dir, SPEAKERS, "speakers-2026-real.json");
  const head = commitTree(dir, "head");

  const files = changedFiles(dir, base, head);
  assert.equal(files.includes(target), false, "condition (3) must not fire");
  assert.equal(files.includes(SPEAKERS), true);

  const baseEntry = lsTreeEntry(dir, base, SPEAKERS);
  const headEntry = lsTreeEntry(dir, head, SPEAKERS);
  assert.equal(baseEntry.mode, "100644");
  assert.equal(headEntry.mode, "120000");

  const triggerPaths = resolveArchiveDataTriggerPaths(base, head, {
    cwd: dir,
  });
  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir, changedFiles: files }
  );
  assert.deepEqual(nonRegularEntries, [SPEAKERS]);
});

test("repointed symlink is flagged by oid comparison when mode stays 120000", () => {
  const dir = initArchiveRepo();
  const targetA = "prisma/seed-data/speakers-a.json";
  const targetB = "prisma/seed-data/speakers-b.json";
  writeTree(dir, {
    [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
    [targetA]: speakersJson("A"),
    [targetB]: speakersJson("B"),
  });
  symlinkArchivePath(dir, SPEAKERS, "speakers-a.json");
  const base = commitTree(dir, "base");
  rmSync(join(dir, SPEAKERS));
  symlinkArchivePath(dir, SPEAKERS, "speakers-b.json");
  const head = commitTree(dir, "head");

  const baseEntry = lsTreeEntry(dir, base, SPEAKERS);
  const headEntry = lsTreeEntry(dir, head, SPEAKERS);
  assert.equal(baseEntry.mode, "120000");
  assert.equal(headEntry.mode, "120000");
  assert.notEqual(
    baseEntry.oid,
    headEntry.oid,
    "repoint must change the symlink blob oid"
  );

  const files = changedFiles(dir, base, head);
  assert.equal(files.includes(targetA), false);
  assert.equal(files.includes(targetB), false);

  const triggerPaths = resolveArchiveDataTriggerPaths(base, head, {
    cwd: dir,
  });
  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir, changedFiles: files }
  );
  assert.deepEqual(nonRegularEntries, [SPEAKERS]);
});

test("symlink whose target escapes the repo root is flagged fail-closed", () => {
  const dir = initArchiveRepo();
  writeTree(dir, {
    [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
    [UNRELATED]: "export const n = 1;\n",
  });
  // SPEAKERS lives two directories deep, so three `..` segments escape
  // the repo root after posix.normalize of the join.
  symlinkArchivePath(dir, SPEAKERS, "../../../outside");
  const base = commitTree(dir, "base");
  writeTree(dir, { [UNRELATED]: "export const n = 2;\n" });
  const head = commitTree(dir, "head");

  const baseEntry = lsTreeEntry(dir, base, SPEAKERS);
  const headEntry = lsTreeEntry(dir, head, SPEAKERS);
  assert.equal(baseEntry.mode, "120000");
  assert.equal(headEntry.mode, "120000");
  assert.equal(
    baseEntry.oid,
    headEntry.oid,
    "condition (1) must not fire: the traversal symlink is byte-identical"
  );

  const files = changedFiles(dir, base, head);
  assert.deepEqual(files, [UNRELATED]);

  const triggerPaths = resolveArchiveDataTriggerPaths(base, head, {
    cwd: dir,
  });
  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir, changedFiles: files }
  );
  assert.deepEqual(nonRegularEntries, [SPEAKERS]);
});

test("unchanged symlink whose target is an absolute path is flagged fail-closed", () => {
  const dir = initArchiveRepo();
  const absoluteTarget = "/tmp/archive.json";
  writeTree(dir, {
    [ARCHIVE_DATA_MANIFEST_PATH]: manifestJson([SPEAKERS]),
    [UNRELATED]: "export const n = 1;\n",
  });
  // POSIX-absolute blob target. posix.join does not special-case this: it
  // concatenates the leading slash away, so the existing post-join
  // isAbsolute(joined) check never fires. Condition (1) also must not fire
  // — the symlink is byte-identical at base and head.
  symlinkArchivePath(dir, SPEAKERS, absoluteTarget);
  const base = commitTree(dir, "base");
  writeTree(dir, { [UNRELATED]: "export const n = 2;\n" });
  const head = commitTree(dir, "head");

  const baseEntry = lsTreeEntry(dir, base, SPEAKERS);
  const headEntry = lsTreeEntry(dir, head, SPEAKERS);
  assert.equal(baseEntry.mode, "120000");
  assert.equal(headEntry.mode, "120000");
  assert.equal(
    baseEntry.oid,
    headEntry.oid,
    "condition (1) must not fire: the absolute-target symlink is byte-identical"
  );

  const files = changedFiles(dir, base, head);
  assert.deepEqual(files, [UNRELATED]);
  const fabricatedJoin = `${dirname(SPEAKERS)}/tmp/archive.json`;
  assert.equal(
    files.includes(fabricatedJoin),
    false,
    "condition (3)'s changedSet.has(fabricated join) must not fire"
  );

  const triggerPaths = resolveArchiveDataTriggerPaths(base, head, {
    cwd: dir,
  });
  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir, changedFiles: files }
  );
  assert.deepEqual(nonRegularEntries, [SPEAKERS]);
});

test("workflow runs agent-archive-data.mjs immediately after mutation-proof with the same env pattern", () => {
  const yaml = readFileSync(SENSOR_WORKFLOW, "utf8");
  const doc = load(yaml);
  const job = doc?.jobs?.["spec-and-test-integrity"];
  assert.ok(job, "missing spec-and-test-integrity job");
  const steps = Array.isArray(job.steps) ? job.steps : [];
  const mutationIndex = steps.findIndex(
    (step) =>
      typeof step?.run === "string" &&
      step.run.includes("agent-mutation-proof.mjs")
  );
  const archiveIndex = steps.findIndex(
    (step) =>
      typeof step?.run === "string" &&
      step.run.includes("agent-archive-data.mjs")
  );
  assert.notEqual(mutationIndex, -1, "missing mutation-proof step");
  assert.notEqual(archiveIndex, -1, "missing archive-data step");
  assert.equal(
    archiveIndex,
    mutationIndex + 1,
    "archive-data step must sit immediately after mutation-proof"
  );

  const step = steps[archiveIndex];
  assert.equal(Object.hasOwn(step, "if"), false);
  assert.equal(step["continue-on-error"], undefined);
  assert.equal(step["working-directory"], "trusted-base");
  assert.equal(
    step.env?.BASE_SHA,
    "${{ github.event.pull_request.base.sha }}"
  );
  assert.equal(
    step.env?.HEAD_SHA,
    "${{ github.event.pull_request.head.sha }}"
  );
  assert.match(
    step.run,
    /node scripts\/agent-archive-data\.mjs --base "\$BASE_SHA" --head "\$HEAD_SHA" --event "\$GITHUB_EVENT_PATH"/
  );
});
