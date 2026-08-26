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
  const nonRegularEntries = detectArchiveNonRegularEntries(
    base,
    head,
    triggerPaths,
    { cwd: dir }
  );
  return analyzeArchiveDataMarker({
    changedFiles: changedFiles(dir, base, head),
    triggerPaths,
    metadata: parseQualityMetadata(body, REPOSITORY),
    nonRegularEntries,
  });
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
