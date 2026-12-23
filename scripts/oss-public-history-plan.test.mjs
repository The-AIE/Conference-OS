// Copyright (c) 2026 Mark R. Hinkle
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasFullHistory } from "./lib/pinned-history.mjs";
import {
  checkPlan,
  historicalBlobIds,
  remapGitleaksIgnore,
  livePaths,
  loadLists,
  parsePathList,
  pathMatches,
  supersededBlobIds,
  verifyScrubbed,
} from "./oss/public-history-plan.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function tempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "public-history-plan-"));
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  const write = (path, body) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  };
  const commit = (msg) => {
    git("add", "-A");
    git("commit", "-q", "--no-verify", "-m", msg);
  };
  return { dir, git, write, commit, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("parsePathList keeps literal paths and skips comments", () => {
  assert.deepEqual(
    parsePathList("# heading\n\ndocs/ata/\n  public/2027/  \n# end\nsrc/x.json\n"),
    ["docs/ata/", "public/2027/", "src/x.json"]
  );
});

test("parsePathList refuses anything the live-path guard cannot match exactly", () => {
  assert.throws(() => parsePathList("glob:public/*.png"), /only literal/);
  assert.throws(() => parsePathList("regex:^tmp/"), /only literal/);
  assert.throws(() => parsePathList("/etc/passwd"), /repository-relative/);
  assert.throws(() => parsePathList("docs/../secrets"), /repository-relative/);
  assert.throws(() => parsePathList("public/*.svg"), /wildcards/);
});

test("pathMatches follows filter-repo literal semantics", () => {
  assert.equal(pathMatches("docs/ata/", "docs/ata/brief/x.pdf"), true);
  assert.equal(pathMatches("docs/ata/", "docs/ata-config-todo.md"), false);
  assert.equal(pathMatches("docs/ata", "docs/ata/brief/x.pdf"), true);
  assert.equal(pathMatches("docs/ata", "docs/ata-config-todo.md"), false);
  assert.equal(pathMatches("tmp/", "src/tmp/x.ts"), false);
  assert.equal(pathMatches("a.json", "a.json"), true);
  assert.equal(pathMatches("a.json", "a.json.bak"), false);
});

test("the literal scrub inventory covers every removed internal case-study path", () => {
  const { strip } = loadLists();
  const removed = ["docs/BUILDING-CONFERENCEOS-CASE-STUDY.md", "docs/case-study-appendices/README.md", "docs/case-study-assets/case-study-pdf.css", "docs/case-study-assets/delivery-velocity.svg", "docs/case-study-assets/review-feedback-incidence.svg", "scripts/build-conferenceos-case-study-pdf.mjs"];
  const assets = ["ai-delivery-loop.svg", "cortex-architecture.svg", "product-architecture.svg"];
  const directory = strip.find((entry) => entry === "docs/case-study-assets/");
  assert.equal(directory, "docs/case-study-assets/");
  for (const path of removed) assert.equal(strip.some((entry) => pathMatches(entry, path)), true, `public-history scrub inventory misses ${path}`);
  for (const name of assets) assert.equal(pathMatches(directory, `docs/case-study-assets/${name}`), true, `case-study asset directory does not cover ${name}`);
});

test("livePaths reports only entries that still match a tracked file", () => {
  const tracked = ["docs/ata-moved.md", "public/2027/cover.webp", "src/a.ts"];
  assert.deepEqual(livePaths(["docs/ata/", "public/2027/", "tmp/"], tracked), [
    "public/2027/",
  ]);
});

test("supersededBlobIds strips every earlier version but never the current one", () => {
  const r = tempRepo();
  try {
    r.write("speakers.json", '{"name":"Real Person"}\n');
    r.commit("real data");
    const realId = r.git("rev-parse", "HEAD:speakers.json");
    r.write("speakers.json", '{"name":"Fixture Person"}\n');
    r.commit("fixtures");
    const fixtureId = r.git("rev-parse", "HEAD:speakers.json");
    assert.deepEqual(historicalBlobIds(r.dir, "speakers.json"), [realId, fixtureId]);
    assert.deepEqual(supersededBlobIds(r.dir, "speakers.json"), [realId]);
  } finally {
    r.cleanup();
  }
});

test("checkPlan refuses a live strip path and a missing superseded path", () => {
  const r = tempRepo();
  try {
    r.write("docs/ata/plan.html", "<p>private</p>\n");
    r.write("keep.json", "{}\n");
    r.commit("init");
    const problems = checkPlan(r.dir, {
      strip: ["docs/ata/", "tmp/"],
      superseded: ["keep.json", "gone.json"],
    });
    assert.equal(problems.length, 2);
    assert.match(problems[0], /still tracked at HEAD.*docs\/ata\//);
    assert.match(problems[1], /not tracked at HEAD: gone\.json/);
  } finally {
    r.cleanup();
  }
});

test("verifyScrubbed finds a deleted path and an earlier version still in history", () => {
  const r = tempRepo();
  try {
    r.write("docs/ata/plan.html", "<p>private</p>\n");
    r.write("speakers.json", '{"name":"Real Person"}\n');
    r.commit("init");
    r.git("rm", "-q", "-r", "docs/ata");
    r.write("speakers.json", '{"name":"Fixture Person"}\n');
    r.commit("tree scrub only");
    const lists = { strip: ["docs/ata/"], superseded: ["speakers.json"] };
    // A tree-only scrub is not a history scrub: both still show up.
    const problems = verifyScrubbed(r.dir, lists);
    assert.equal(problems.length, 2);
    assert.match(problems[0], /still in history: docs\/ata\/plan\.html/);
    assert.match(problems[1], /speakers\.json still has 1 earlier version/);
    assert.deepEqual(checkPlan(r.dir, lists), []);
  } finally {
    r.cleanup();
  }
});

test("a live path with a non-ASCII name is matched, not hidden by git quoting", () => {
  const r = tempRepo();
  try {
    r.write("tmp/café notes.txt", "live\n");
    r.commit("init");
    const problems = checkPlan(r.dir, { strip: ["tmp/"], superseded: [] });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /still tracked at HEAD.*tmp\//);
  } finally {
    r.cleanup();
  }
});

test("checkPlan refuses an earlier version that is live elsewhere at HEAD", () => {
  // --strip-blobs-with-ids works by content, so stripping it would delete
  // the other, live file from every commit.
  const r = tempRepo();
  try {
    r.write("speakers.json", '{"shared":true}\n');
    r.write("config/defaults.json", '{"shared":true}\n');
    r.commit("same content at two paths");
    r.write("speakers.json", '{"name":"Fixture"}\n');
    r.commit("speakers become fixtures");
    const problems = checkPlan(r.dir, { strip: [], superseded: ["speakers.json"] });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /earlier version of speakers\.json .* is live at HEAD as config\/defaults\.json/);
  } finally {
    r.cleanup();
  }
});

test("checkPlan finds a stripped file's content under its old name", () => {
  const r = tempRepo();
  try {
    r.write("docs/plan-draft.md", "private plan\n");
    r.commit("draft");
    mkdirSync(join(r.dir, "docs/private"), { recursive: true });
    r.git("mv", "docs/plan-draft.md", "docs/private/plan.md");
    r.commit("move");
    r.git("rm", "-q", "-r", "docs/private");
    r.write("README.md", "public\n");
    r.commit("remove");
    const lists = { strip: ["docs/private/"], superseded: [] };
    const problems = checkPlan(r.dir, lists);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /content of stripped docs\/private\/plan\.md also lived at docs\/plan-draft\.md/);
    assert.deepEqual(checkPlan(r.dir, { strip: ["docs/private/", "docs/plan-draft.md"], superseded: [] }), []);
  } finally {
    r.cleanup();
  }
});

test("verifyScrubbed reports a changed HEAD tree", () => {
  const r = tempRepo();
  try {
    r.write("a.txt", "a\n");
    r.commit("init");
    const problems = verifyScrubbed(r.dir, { strip: [], superseded: [] }, "0".repeat(40));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /HEAD tree changed/);
  } finally {
    r.cleanup();
  }
});

test("remapGitleaksIgnore follows the commit map and drops gone findings", () => {
  const a = "a".repeat(40), b = "b".repeat(40), c = "c".repeat(40), z = "0".repeat(40);
  const text = [
    "# reviewed false positives",
    `${a}:tests/x.test.ts:generic-api-key:12`,
    `${b}:tests/pruned.test.ts:generic-api-key:3`,
    `${c}:docs/ata/plan.md:generic-api-key:9`,
    "src/live.ts:generic-api-key:4",
    "",
  ].join("\n");
  const map = new Map([[a, "1".repeat(40)], [b, z], [c, "2".repeat(40)]]);
  const out = remapGitleaksIgnore(text, map, (p) => p.startsWith("docs/ata/"));
  assert.equal(out.mapped, 1);
  assert.equal(out.dropped, 2);
  assert.equal(
    out.text,
    ["# reviewed false positives", `${"1".repeat(40)}:tests/x.test.ts:generic-api-key:12`, "src/live.ts:generic-api-key:4", ""].join("\n")
  );
});

test("scrub-public-history.sh refuses a clone with uncommitted changes and leaves them alone", () => {
  const r = tempRepo();
  try {
    r.write("keep.txt", "public\n");
    r.commit("init");
    r.write("keep.txt", "edited, not committed\n");
    const script = join(repoRoot, "scripts/oss/scrub-public-history.sh");
    const run = spawnSync("bash", [script, r.dir], { encoding: "utf8" });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /has uncommitted changes/);
    assert.equal(readFileSync(join(r.dir, "keep.txt"), "utf8"), "edited, not committed\n");
  } finally {
    r.cleanup();
  }
});

test("scrub-public-history.sh sees untracked files even when config hides them from status", () => {
  const r = tempRepo();
  try {
    r.write("keep.txt", "public\n");
    r.commit("init");
    r.git("config", "status.showUntrackedFiles", "no");
    r.write("notes.txt", "untracked\n");
    assert.equal(r.git("status", "--porcelain"), "", "fixture: status should not list the file");
    const script = join(repoRoot, "scripts/oss/scrub-public-history.sh");
    const run = spawnSync("bash", [script, r.dir], { encoding: "utf8" });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /has uncommitted changes/);
    assert.equal(readFileSync(join(r.dir, "notes.txt"), "utf8"), "untracked\n");
  } finally {
    r.cleanup();
  }
});

test("scrub-public-history.sh refuses edits that git status hides behind assume-unchanged", () => {
  const r = tempRepo();
  try {
    r.write("keep.txt", "public\n");
    r.commit("init");
    r.git("update-index", "--assume-unchanged", "keep.txt");
    r.write("keep.txt", "edited, hidden from status\n");
    assert.equal(r.git("status", "--porcelain"), "", "fixture: status should not see the edit");
    const script = join(repoRoot, "scripts/oss/scrub-public-history.sh");
    const run = spawnSync("bash", [script, r.dir], { encoding: "utf8" });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /flagged assume-unchanged or skip-worktree/);
    assert.equal(readFileSync(join(r.dir, "keep.txt"), "utf8"), "edited, hidden from status\n");
  } finally {
    r.cleanup();
  }
});

test("scrub-public-history.sh refuses a clone whose status cannot be read", () => {
  const r = tempRepo();
  try {
    r.write("keep.txt", "public\n");
    r.commit("init");
    r.write("keep.txt", "edited, not committed\n");
    // An invalid color.status makes git status exit non-zero with no output.
    r.git("config", "color.status", "not-a-boolean");
    const script = join(repoRoot, "scripts/oss/scrub-public-history.sh");
    const run = spawnSync("bash", [script, r.dir], { encoding: "utf8" });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /cannot read the status/);
    assert.equal(readFileSync(join(r.dir, "keep.txt"), "utf8"), "edited, not committed\n");
  } finally {
    r.cleanup();
  }
});

const hasFilterRepo = spawnSync("git", ["filter-repo", "--version"]).status === 0;

test("scrub-public-history.sh end to end on a throwaway repo", { skip: !hasFilterRepo && "git-filter-repo not installed" }, () => {
  const r = tempRepo();
  try {
    // The real lists must apply cleanly, so the fixture uses listed paths.
    const lists = loadLists();
    const strippedPath = lists.strip.find((e) => !e.endsWith("/")) ?? `${lists.strip[0]}x.txt`;
    const superseded = lists.superseded[0];
    r.write(strippedPath, "private\n");
    lists.superseded.forEach((path, i) => r.write(path, `{"real":"person ${i}"}\n`));
    r.write("keep.txt", "public\n");
    // Same shape as the sponsorship commit message the scrub rewrites; the
    // numbers are made up.
    r.commit(
      [
        "private era",
        "",
        "- Levels: Platinum/Title $9k x9, Gold $8k x8, Silver $7k x7,",
        "  Booth $6k x6, Logo $5.5k open; Community Partner comped x5",
        "- Add-ons: all 11 one-offs with inventory (Workshop Track x4,",
        "  Evening Reception x3, ...).",
        "- Booth floor: 2 x 20x10 + 9 x 10x10.",
      ].join("\n")
    );
    const oldHead = r.git("rev-parse", "HEAD");
    r.git("rm", "-q", strippedPath);
    lists.superseded.forEach((path, i) => r.write(path, `{"fixture":${i}}\n`));
    r.write(".gitleaksignore", `${oldHead}:keep.txt:generic-api-key:1\n`);
    r.commit("public era");
    const tree = r.git("rev-parse", "HEAD^{tree}");
    const script = join(repoRoot, "scripts/oss/scrub-public-history.sh");
    const run = spawnSync("bash", [script, r.dir], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr + run.stdout);
    assert.match(run.stdout, /verify: OK/);
    const log = r.git("log", "--all", "--format=", "--name-only");
    assert.ok(!log.split("\n").includes(strippedPath), "stripped path survived");
    assert.equal(r.git("log", "--all", "--format=%H", "--", superseded).split("\n").filter(Boolean).length >= 1, true);
    const remapped = readFileSync(join(r.dir, ".gitleaksignore"), "utf8");
    assert.ok(!remapped.includes(oldHead), "fingerprint still names the old commit");
    assert.equal(r.git("rev-parse", "HEAD~1^{tree}"), tree, "the rewrite changed HEAD's tree");
    assert.match(r.git("log", "-1", "--format=%B"), /Signed-off-by:/);
    const messages = r.git("log", "--all", "--format=%B");
    assert.doesNotMatch(messages, /\$9k|x9\b|\$5\.5k|Workshop Track x4|Evening Reception x3|2 x 20x10/);
    assert.match(messages, /- Levels: Platinum\/Title, Gold, Silver, Booth, and Logo, each with a price and\n  a sponsor cap; Community Partner comped\n/);
    assert.match(messages, /- Add-ons: all 11 one-offs with inventory \(Workshop Track,\n  Evening Reception, \.\.\.\)\./);
    assert.match(messages, /- Booth floor sized to the booth-bearing levels\./);
  } finally {
    r.cleanup();
  }
});

test("checkPlan rev HEAD ignores stripped content copied only on an unreachable side branch", () => {
  // A full CI checkout has every open branch. A copy that is not in HEAD's
  // history must not fail the release guard; the default walk still must.
  const r = tempRepo();
  try {
    const body = "private plan\n";
    r.write("docs/private/plan.md", body);
    r.commit("private");
    r.git("rm", "-q", "-r", "docs/private");
    r.write("README.md", "public\n");
    r.commit("remove from main");
    r.git("branch", "side");
    r.git("checkout", "-q", "side");
    r.write("src/components/pack-prospectus.tsx", body);
    r.commit("copy onto side branch");
    r.git("checkout", "-q", "main");
    const ancestor = spawnSync(
      "git",
      ["-C", r.dir, "merge-base", "--is-ancestor", "side", "HEAD"],
      { encoding: "utf8" }
    );
    assert.notEqual(ancestor.status, 0, "fixture: side must not be reachable from HEAD");
    const lists = { strip: ["docs/private/"], superseded: [] };
    const problems = checkPlan(r.dir, lists);
    assert.equal(problems.length, 1);
    assert.match(
      problems[0],
      /content of stripped docs\/private\/plan\.md also lived at src\/components\/pack-prospectus\.tsx/
    );
    assert.deepEqual(checkPlan(r.dir, lists, { rev: "HEAD" }), []);
  } finally {
    r.cleanup();
  }
});

test("release guard: nothing on the public strip list is tracked again", () => {
  const lists = loadLists();
  assert.ok(lists.strip.length > 0, "strip list is empty");
  assert.ok(lists.superseded.length > 0, "superseded list is empty");
  assert.deepEqual(checkPlan(repoRoot, lists, { rev: "HEAD" }), []);
});

test("release plan strips every document removed by archive cleanup without matching live review assets", (t) => {
  const strip = loadLists().strip;
  const historicalRenamePaths = [
    "docs/2026-07-bigger-stuff.md",
    "docs/archive/2026-07-27/2026-07-bigger-stuff.md",
  ];
  const removed = ["docs/archive/2026-07-27/NEXT.md", "docs/archive/2026-07-27/README.md", "docs/archive/2026-07-27/architecture-notes.md", ...historicalRenamePaths, "docs/NEXT.md", "docs/architecture-notes.md", "docs/integrations/luma-checkout.md", "docs/archive/luma-checkout.md", "docs/config-audit.md", "docs/review/528/README.md", "docs/review/528/selected-quote-desktop.png", "docs/review/528/selected-quote-mobile.png"];
  for (const path of removed) assert.ok(strip.some((entry) => pathMatches(entry, path)), path);
  for (const path of historicalRenamePaths) {
    assert.ok(strip.includes(path), `${path} must be a literal strip entry`);
  }
  for (const path of historicalRenamePaths) {
    if (!hasFullHistory({ cwd: repoRoot })) {
      t.skip("public-history proof needs a full clone of origin/main");
      break;
    }
    assert.ok(historicalBlobIds(repoRoot, path, { rev: "origin/main" }).length > 0, `${path} must exist in public history`);
  }
  for (const path of ["docs/review/573/README.md", "docs/review/573/group-desktop.png", "docs/review/573/refund-mobile.png"]) assert.equal(strip.some((entry) => pathMatches(entry, path)), false, path);
});
