/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Run: node --test scripts/upstream-sync-tracker.test.mjs
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { REPOSITORY_LOCATION_VARS } from "./lib/pinned-history.mjs";
import {
  STATUSES,
  assertOutsideTree,
  main,
  parseArgs,
  readSyncState,
  requestKey,
  trackUpstreamSync,
} from "./upstream-sync-tracker.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LABEL = "downstream-a";
const sha = (hexChar) => hexChar.repeat(40);
const BASE = sha("0");
const PIN = sha("f");
const ADD_TABLE = "prisma/migrations/20260201000000_add_table/migration.sql";

const change = (id, subject, files) => ({ sha: sha(id), subject, patchId: `patch-${id}`, files });
const track = (input) =>
  trackUpstreamSync({
    downstream: LABEL,
    lastVerifiedSync: BASE,
    pinnedRevision: PIN,
    changes: [],
    ...input,
    state: { commits: [], files: {}, migrations: [], ...input.state },
  });
const statuses = (report) => Object.fromEntries(report.changes.map((entry) => [entry.subject, entry.status]));

test("every upstream change gets exactly one of the four statuses", () => {
  const report = track({
    changes: [
      change("a", "merged", { "app/a.ts": "a1" }),
      change("b", "cherry-picked", { "app/b.ts": "b1" }),
      change("c", "ported", { "app/c.ts": "c1" }),
      change("d", "declined", { "app/d.ts": "d1" }),
      change("e", "not synced", { "app/e.ts": "e1" }),
    ],
    state: {
      commits: [{ sha: sha("a") }, { sha: sha("9"), patchId: "patch-b" }],
      // The cherry-pick was edited locally afterwards: the patch still matches.
      files: { "app/a.ts": "a1", "app/b.ts": "b1-local", "app/c.ts": "c1" },
    },
    ledger: [{ change: sha("d"), decision: "excluded", rationale: "feature is not offered on this install" }],
  });
  assert.deepEqual(statuses(report), {
    merged: "applied",
    "cherry-picked": "applied",
    ported: "equivalent",
    declined: "excluded",
    "not synced": "pending",
  });
  assert.deepEqual(report.changes.map((entry) => entry.reason), ["same-commit", "same-patch", "same-content", "ledger", "missing"]);
  assert.deepEqual(report.summary, { total: 5, conflicts: 0, applied: 2, equivalent: 1, excluded: 1, pending: 1, drifted: 1 });
  assert.deepEqual(report.changes[1].differing, ["app/b.ts"], "the drifted path is named on the applied entry");
  for (const entry of report.changes) assert.ok(STATUSES.includes(entry.status));
  assert.equal(STATUSES.reduce((sum, status) => sum + report.summary[status], 0), report.summary.total);
});

test("a missed feature is pending and lands in a review-gated proposal", () => {
  const report = track({ changes: [change("a", "feat: missed", { "app/feature.ts": "f1" })] });
  const [entry] = report.changes;
  assert.equal(entry.status, "pending");
  assert.deepEqual(entry.differing, ["app/feature.ts"]);
  assert.deepEqual(entry.conflicts, []);
  assert.equal(report.proposal.state, "ready");
  assert.equal(report.proposal.reviewRequired, true);
  assert.equal(report.proposal.automaticPropagation, true);
  assert.equal(report.proposal.baseRevision, BASE);
  assert.equal(report.proposal.targetRevision, PIN);
  assert.deepEqual(report.proposal.changes, [{ sha: sha("a"), subject: "feat: missed", requestKey: requestKey(LABEL, sha("a")) }]);
  assert.match(report.proposal.body, /Review is required before merge/);
  assert.deepEqual(report.requestedKeys, [requestKey(LABEL, sha("a"))]);
});

test("a squash merge is equivalent, and only the squashed changes are", () => {
  const changes = [
    change("a", "feat: first half", { "app/x.ts": "x1" }),
    change("b", "feat: second half", { "app/x.ts": "x2", "app/y.ts": "y1" }),
  ];
  const squashed = { commits: [{ sha: sha("9"), patchId: "patch-squash" }] };

  const whole = track({ changes, state: { ...squashed, files: { "app/x.ts": "x2", "app/y.ts": "y1" } } });
  assert.deepEqual(whole.changes.map((entry) => [entry.status, entry.reason]), [
    ["equivalent", "same-content"],
    ["equivalent", "same-content"],
  ]);
  assert.equal(whole.proposal, null);

  // Only the first change was squashed in: the second one is still missing.
  const partial = track({ changes, state: { ...squashed, files: { "app/x.ts": "x1" } } });
  assert.deepEqual(partial.changes.map((entry) => entry.status), ["equivalent", "pending"]);
  assert.deepEqual(partial.proposal.changes.map((entry) => entry.sha), [sha("b")]);

  // A local edit on top of the squash is not upstream content.
  const edited = track({ changes, state: { ...squashed, files: { "app/x.ts": "x2-local", "app/y.ts": "y1" } } });
  assert.deepEqual(edited.changes.map((entry) => entry.status), ["pending", "pending"]);
});

test("a migration that diverged downstream is a conflict and blocks propagation", () => {
  const report = track({
    changes: [change("a", "feat: add table", { [ADD_TABLE]: "upstream-sql" })],
    state: { files: { [ADD_TABLE]: "local-sql" }, migrations: ["20260201000000_add_table"] },
  });
  assert.equal(report.changes[0].status, "pending");
  assert.deepEqual(report.changes[0].conflicts, [{ kind: "migration-diverged", migration: "20260201000000_add_table" }]);
  assert.equal(report.summary.conflicts, 1);
  assert.equal(report.proposal.state, "blocked");
  assert.equal(report.proposal.automaticPropagation, false);
  assert.equal(report.proposal.reviewRequired, true);
  assert.deepEqual(report.proposal.changes, []);
  assert.deepEqual(report.proposal.blockedBy.map((b) => [b.sha, b.kind]), [[sha("a"), "migration-diverged"]]);
  assert.match(report.proposal.body, /BLOCKED/);
  assert.deepEqual(report.requestedKeys, []);
});

test("an upstream migration that sorts before a downstream-only one blocks the whole proposal", () => {
  const changes = [
    change("a", "feat: add table", { [ADD_TABLE]: "upstream-sql" }),
    change("b", "feat: unrelated", { "app/feature.ts": "f1" }),
  ];
  const report = track({ changes, state: { migrations: ["20260101000000_init", "20260301000000_local_table"] } });
  assert.deepEqual(report.changes[0].conflicts, [
    { kind: "migration-out-of-order", migration: "20260201000000_add_table", latestDownstream: "20260301000000_local_table" },
  ]);
  assert.deepEqual(report.changes[1].conflicts, []);
  assert.equal(report.proposal.state, "blocked");
  assert.equal(report.proposal.automaticPropagation, false);
  assert.equal(report.proposal.reviewRequired, true);
  assert.deepEqual(report.proposal.changes.map((entry) => entry.sha), [sha("b")]);
  assert.deepEqual(report.requestedKeys, [], "a blocked proposal requests nothing");

  const inOrder = track({ changes, state: { migrations: ["20260101000000_init"] } });
  assert.equal(inOrder.summary.conflicts, 0);
  assert.equal(inOrder.proposal.state, "ready");
  assert.equal(inOrder.proposal.automaticPropagation, true);
  assert.deepEqual(inOrder.proposal.changes.map((entry) => entry.sha), [sha("a"), sha("b")]);
});

test("a ledger decision with a rationale resolves the conflict and unblocks the rest", () => {
  const report = track({
    changes: [
      change("a", "feat: add table", { [ADD_TABLE]: "upstream-sql" }),
      change("b", "feat: unrelated", { "app/feature.ts": "f1" }),
    ],
    state: { migrations: ["20260301000000_local_table"] },
    ledger: [{ change: sha("a"), decision: "equivalent", rationale: "the table ships in the local migration" }],
  });
  assert.deepEqual(report.changes.map((entry) => entry.status), ["equivalent", "pending"]);
  assert.equal(report.changes[0].reason, "ledger");
  assert.equal(report.proposal.state, "ready");
  assert.equal(report.proposal.reviewRequired, true);
  assert.deepEqual(report.proposal.changes.map((entry) => entry.sha), [sha("b")]);
});

test("an intentional site override is excluded only with a rationale", () => {
  const changes = [change("a", "feat: restyle", { "theme/brand.css": "upstream-css" })];
  const state = { files: { "theme/brand.css": "site-css" } };

  const declared = track({
    changes,
    state,
    ledger: [{ path: "theme/", decision: "site-override", rationale: "this install keeps its own theme" }],
  });
  assert.equal(declared.changes[0].status, "excluded");
  assert.equal(declared.changes[0].reason, "site-override");
  assert.equal(declared.changes[0].rationale, "this install keeps its own theme");
  assert.equal(declared.proposal, null);
  assert.deepEqual(declared.ledgerProblems, []);

  for (const rationale of [undefined, "", "   "]) {
    const bare = track({ changes, state, ledger: [{ path: "theme/", decision: "site-override", rationale }] });
    assert.equal(bare.changes[0].status, "pending");
    assert.deepEqual(bare.ledgerProblems, [{ index: 0, target: "theme/", problem: "missing rationale" }]);
  }

  const undeclared = track({ changes, state });
  assert.equal(undeclared.changes[0].status, "pending", "a silent divergence is not an override");
});

test("an override covers only its own paths, and its rationale stays out of the proposal", () => {
  const report = track({
    changes: [change("a", "feat: restyle and fix", { "theme/brand.css": "upstream-css", "app/fix.ts": "fix1" })],
    state: { files: { "theme/brand.css": "site-css" } },
    ledger: [
      { path: "theme/brand.css", decision: "site-override", rationale: "private-evidence-marker" },
      { change: sha("a"), decision: "approved", rationale: "not a known decision" },
    ],
  });
  const [entry] = report.changes;
  assert.equal(entry.status, "pending");
  assert.deepEqual(entry.differing, ["app/fix.ts", "theme/brand.css"]);
  assert.deepEqual(entry.overridden, ["theme/brand.css"]);
  assert.deepEqual(report.ledgerProblems, [{ index: 1, target: sha("a"), problem: "unknown decision or target" }]);
  assert.doesNotMatch(JSON.stringify(report.proposal), /private-evidence-marker/);
});

test("a rerun does not duplicate sync requests", () => {
  const changes = [change("a", "feat: one", { "app/one.ts": "o1" }), change("b", "feat: two", { "app/two.ts": "t1" })];
  const first = track({ changes });
  assert.deepEqual(first.proposal.changes.map((entry) => entry.sha), [sha("a"), sha("b")]);
  assert.deepEqual(track({ changes }), first, "the same input gives the same report and the same keys");

  const rerun = track({ changes, requestedKeys: first.requestedKeys });
  assert.equal(rerun.proposal, null);
  assert.deepEqual(rerun.requestedKeys, first.requestedKeys);
  assert.deepEqual(rerun.changes.map((entry) => [entry.status, entry.alreadyRequested]), [["pending", true], ["pending", true]]);

  // The pin moves: only the change that was never requested is proposed.
  const moved = track({
    changes: [...changes, change("c", "feat: three", { "app/three.ts": "h1" })],
    requestedKeys: first.requestedKeys,
  });
  assert.deepEqual(moved.proposal.changes.map((entry) => entry.sha), [sha("c")]);
  assert.notEqual(moved.proposal.key, first.proposal.key);
  assert.equal(moved.requestedKeys.length, 3);
  assert.notEqual(requestKey("downstream-b", sha("a")), requestKey(LABEL, sha("a")));
});

test("revisions must be pinned and changes unique", () => {
  for (const key of ["lastVerifiedSync", "pinnedRevision"]) {
    for (const value of ["main", "HEAD", sha("a").slice(1), sha("A"), undefined]) {
      assert.throws(() => track({ [key]: value }), /pinned revision \(40 hex characters\)/);
    }
  }
  assert.throws(() => track({ changes: [change("a", "x", {}), change("a", "y", {})] }), /duplicate upstream change/);
  assert.throws(() => track({ downstream: "" }), /label is required/);
  assert.equal(track({ changes: [change("a", "empty", {})] }).changes[0].status, "pending", "an empty change is never assumed synced");
});

test("parseArgs maps flags and rejects unknown or valueless ones", () => {
  assert.deepEqual(parseArgs(["--label", LABEL, "--pin", PIN]), { help: false, label: LABEL, pin: PIN });
  assert.equal(parseArgs(["-h"]).help, true);
  assert.throws(() => parseArgs(["--push"]), /Unknown argument/);
  assert.throws(() => parseArgs(["constructor"]), /Unknown argument/);
  assert.throws(() => parseArgs(["--pin"]), /requires a value/);
  assert.throws(() => parseArgs(["--pin", "--label"]), /requires a value/);
});

// Fixture repositories must not pick up the host's git config or an inherited
// GIT_DIR, which would point fixture setup at the caller's repository.
const FIXTURE_GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
for (const name of REPOSITORY_LOCATION_VARS) delete FIXTURE_GIT_ENV[name];
const IDENTITY = ["-c", "commit.gpgsign=false", "-c", "user.name=Example", "-c", "user.email=example@example.invalid"];
const git = (cwd, args, input) =>
  execFileSync("git", [...IDENTITY, ...args], {
    cwd,
    env: FIXTURE_GIT_ENV,
    input,
    encoding: "utf8",
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });

function commit(dir, message, files) {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]).trim();
}

/** Two throwaway repositories: an upstream and a downstream that drifted from it. */
function withFixture(run) {
  const root = mkdtempSync(join(tmpdir(), "upstream-sync-tracker-"));
  try {
    const upstream = join(root, "upstream");
    const downstream = join(root, LABEL);
    mkdirSync(upstream);
    git(upstream, ["init", "-q", "--object-format=sha1", "-b", "main"]);
    const base = commit(upstream, "chore: base", {
      "app/core.txt": "core\n",
      "theme/brand.txt": "upstream brand\n",
      "prisma/migrations/20260101000000_init/migration.sql": "CREATE TABLE a (id int);\n",
    });
    git(root, ["clone", "-q", upstream, downstream]);

    const shas = { base };
    shas.one = commit(upstream, "feat: first half", { "app/one.txt": "one\n" });
    shas.two = commit(upstream, "feat: second half", { "app/two.txt": "two\n" });
    shas.missed = commit(upstream, "feat: missed feature", { "app/missed.txt": "missed\n" });
    shas.restyle = commit(upstream, "feat: restyle", { "theme/brand.txt": "upstream brand v2\n" });
    shas.table = commit(upstream, "feat: add table", { [ADD_TABLE]: "CREATE TABLE b (id int);\n" });
    shas.fix = commit(upstream, "fix: core", { "app/core.txt": "core fixed\n" });

    commit(downstream, "site: brand", { "theme/brand.txt": "site brand\n" });
    commit(downstream, "site: local table", {
      "prisma/migrations/20260301000000_local_table/migration.sql": "CREATE TABLE c (id int);\n",
    });
    git(downstream, ["fetch", "-q", upstream, "main"]);
    git(downstream, ["merge", "-q", "--squash", shas.two]);
    git(downstream, ["commit", "-q", "-m", "sync: squash two upstream changes"]);
    git(downstream, ["cherry-pick", shas.fix]);
    run({ root, upstream, downstream, shas });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("real repositories: squash merge, missed feature, conflicting migration, site override, rerun", () => {
  withFixture(({ root, upstream, downstream, shas }) => {
    const ledgerFile = join(root, "ledger.json");
    const reportFile = join(root, "report.json");
    const override = { path: "theme/", decision: "site-override", rationale: "this install keeps its own theme" };
    const errors = [];
    const runTool = (ledger, extra = []) => {
      writeFileSync(ledgerFile, JSON.stringify(ledger));
      const code = main(
        ["--upstream", upstream, "--downstream", downstream, "--label", LABEL, "--last-verified-sync", shas.base,
          "--pin", shas.fix, "--downstream-base", shas.base, "--ledger", ledgerFile, "--out", reportFile, ...extra],
        { git, error: (text) => errors.push(text) },
      );
      assert.deepEqual(errors, []);
      return { code, report: JSON.parse(readFileSync(reportFile, "utf8")) };
    };

    const first = runTool([override]);
    assert.equal(first.code, 2);
    assert.deepEqual(first.report.changes.map((entry) => [entry.sha, entry.status, entry.reason]), [
      [shas.one, "equivalent", "same-content"],
      [shas.two, "equivalent", "same-content"],
      [shas.missed, "pending", "missing"],
      [shas.restyle, "excluded", "site-override"],
      [shas.table, "pending", "missing"],
      [shas.fix, "applied", "same-patch"],
    ]);
    assert.deepEqual(first.report.changes[4].conflicts, [
      { kind: "migration-out-of-order", migration: "20260201000000_add_table", latestDownstream: "20260301000000_local_table" },
    ]);
    assert.equal(first.report.proposal.state, "blocked");
    assert.equal(first.report.proposal.automaticPropagation, false);
    assert.equal(first.report.proposal.reviewRequired, true);
    assert.deepEqual(first.report.requestedKeys, []);

    // A reviewer resolves the conflict in the ledger: the missed feature is proposed once.
    const resolved = [override, { change: shas.table, decision: "excluded", rationale: "superseded by the local table" }];
    const second = runTool(resolved);
    assert.equal(second.code, 2);
    assert.equal(second.report.proposal.state, "ready");
    assert.equal(second.report.proposal.reviewRequired, true);
    assert.deepEqual(second.report.proposal.changes.map((entry) => entry.sha), [shas.missed]);
    assert.deepEqual(second.report.requestedKeys, [requestKey(LABEL, shas.missed)]);

    const rerun = runTool(resolved, ["--previous", reportFile]);
    assert.equal(rerun.code, 2, "the change is still pending until it lands downstream");
    assert.equal(rerun.report.proposal, null);
    assert.deepEqual(rerun.report.requestedKeys, second.report.requestedKeys);

    // The reviewed sync lands downstream: nothing is pending any more.
    git(downstream, ["cherry-pick", shas.missed]);
    const landed = runTool(resolved, ["--previous", reportFile]);
    assert.equal(landed.code, 0);
    assert.deepEqual(landed.report.summary, { total: 6, conflicts: 0, applied: 2, equivalent: 2, excluded: 2, pending: 0, drifted: 0 });

    // A later downstream revert leaves the commit in history: the change counts as drifted.
    git(downstream, ["revert", "--no-edit", "HEAD"]);
    const reverted = runTool(resolved, ["--previous", reportFile]);
    assert.equal(reverted.report.summary.drifted, 1);
    assert.deepEqual(reverted.report.changes[2].differing, ["app/missed.txt"]);
  });
});

test("real repositories: a merge commit conflict resolution and a mode-only change are accounted", () => {
  const root = mkdtempSync(join(tmpdir(), "upstream-sync-tracker-merge-"));
  try {
    const upstream = join(root, "upstream");
    const downstream = join(root, LABEL);
    mkdirSync(upstream);
    git(upstream, ["init", "-q", "--object-format=sha1", "-b", "main"]);
    const base = commit(upstream, "chore: base", { "app/shared.txt": "base\n", "bin/tool.sh": "echo tool\n" });
    git(root, ["clone", "-q", upstream, downstream]);

    git(upstream, ["checkout", "-q", "-b", "feature"]);
    commit(upstream, "feat: branch edit", { "app/shared.txt": "branch\n" });
    git(upstream, ["checkout", "-q", "main"]);
    commit(upstream, "feat: main edit", { "app/shared.txt": "main\n" });
    try {
      git(upstream, ["merge", "-q", "--no-ff", "feature"]);
    } catch {
      // Expected: both sides edited the same line.
    }
    const merge = commit(upstream, "Merge branch feature with resolution", { "app/shared.txt": "resolved\n" });
    git(upstream, ["update-index", "--chmod=+x", "bin/tool.sh"]);
    git(upstream, ["commit", "-q", "-m", "chore: make tool executable"]);
    const pin = git(upstream, ["rev-parse", "HEAD"]).trim();
    assert.equal(git(upstream, ["rev-list", "--parents", "-n", "1", merge]).trim().split(/\s+/).length, 3);

    const { changes } = readSyncState({
      upstreamDir: upstream, downstreamDir: downstream, lastVerifiedSync: base, pinnedRevision: pin, git,
    });
    assert.ok(changes.some((change) => change.sha === merge), "the merge commit is accounted");

    const reportFile = join(root, "report.json");
    const errors = [];
    const code = main(
      ["--upstream", upstream, "--downstream", downstream, "--label", LABEL, "--last-verified-sync", base,
        "--pin", pin, "--out", reportFile],
      { git, error: (text) => errors.push(text) },
    );
    assert.deepEqual(errors, []);
    assert.equal(code, 2);
    const report = JSON.parse(readFileSync(reportFile, "utf8"));
    const mergeEntry = report.changes.find((entry) => entry.sha === merge);
    assert.equal(mergeEntry.status, "pending");
    assert.deepEqual(mergeEntry.differing, ["app/shared.txt"]);
    const modeEntry = report.changes.find((entry) => entry.subject === "chore: make tool executable");
    assert.equal(modeEntry.status, "pending");
    assert.deepEqual(modeEntry.differing, ["bin/tool.sh"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the reader refuses a sync point that is not behind the pin", () => {
  withFixture(({ upstream, downstream, shas }) => {
    assert.throws(
      () => readSyncState({ upstreamDir: upstream, downstreamDir: downstream, lastVerifiedSync: shas.fix, pinnedRevision: shas.base, git }),
      /not an ancestor of the pinned revision/,
    );
    assert.throws(
      () => readSyncState({ upstreamDir: upstream, downstreamDir: downstream, lastVerifiedSync: shas.base, pinnedRevision: shas.fix, downstreamHead: "--all", git }),
      /invalid downstream revision/,
    );
  });
});

test("private inputs and outputs are refused inside the public tree", () => {
  const root = mkdtempSync(join(tmpdir(), "upstream-sync-tracker-paths-"));
  try {
    assert.throws(() => assertOutsideTree("--ledger", join(REPO_ROOT, "config", "ledger.json"), REPO_ROOT), /outside the public tree/);
    assert.throws(() => assertOutsideTree("--downstream", REPO_ROOT, REPO_ROOT), /outside the public tree/);
    symlinkSync(join(REPO_ROOT, "scripts"), join(root, "link"), "dir");
    assert.throws(() => assertOutsideTree("--out", join(root, "link", "report.json"), REPO_ROOT), /outside the public tree/);
    assert.doesNotThrow(() => assertOutsideTree("--out", join(root, "report.json"), REPO_ROOT));
    // A dangling --out symlink outside the tree that points into it is refused.
    symlinkSync(join(REPO_ROOT, "dangling-report.json"), join(root, "dangling.json"));
    assert.throws(() => assertOutsideTree("--out", join(root, "dangling.json"), REPO_ROOT), /outside the public tree/);
    symlinkSync(join(root, "elsewhere.json"), join(root, "dangling-outside.json"));
    assert.doesNotThrow(() => assertOutsideTree("--out", join(root, "dangling-outside.json"), REPO_ROOT));
    assert.doesNotThrow(() => assertOutsideTree("--out", `${REPO_ROOT}-private/report.json`, REPO_ROOT));

    const required = ["--label", LABEL, "--last-verified-sync", BASE, "--pin", PIN];
    const refusals = [
      ["--downstream", join(REPO_ROOT, "tests")],
      ["--downstream", root, "--ledger", join(REPO_ROOT, "ledger.json")],
      ["--downstream", root, "--previous", join(REPO_ROOT, "report.json")],
      ["--downstream", root, "--out", join(REPO_ROOT, "report.json")],
      ["--downstream", root, "--upstream", root],
    ];
    for (const args of refusals) {
      const errors = [];
      const neverGit = () => assert.fail("git must not run before the path checks pass");
      assert.equal(main([...required, ...args], { git: neverGit, error: (text) => errors.push(text) }), 1);
      assert.match(errors.join("\n"), /must stay outside the public tree/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("main reports usage errors with exit code 1 and prints help with 0", () => {
  const errors = [];
  assert.equal(main(["--label", LABEL], { error: (text) => errors.push(text) }), 1);
  assert.match(errors[0], /--downstream is required/);
  const out = [];
  assert.equal(main(["--help"], { write: (text) => out.push(text) }), 0);
  assert.match(out[0], /--last-verified-sync <sha>/);
});
