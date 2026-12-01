/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PROD_ENDPOINT } from "../tests/fixtures/operator-identifiers.mjs";
import "../tests/fixtures/operator-identifiers.mjs";


/**
 * Fail-closed contract for the project-local verification kit.
 * Run: node --test scripts/verification-kit.test.mjs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseArgs, runCli } from "../verification/cli.mjs";
import { validateFeatureMap } from "../verification/lib/feature-map.mjs";
import { assertCleanupPlanSafe, createKit } from "../verification/lib/kit.mjs";
import { commandOwnsRun, signalOwnedProcess } from "../verification/lib/ownership.mjs";
import { isSensitiveKey, redact, stableStringify } from "../verification/lib/redact.mjs";
import { classifyTarget, readEffectiveEnvFileValues } from "../verification/lib/target.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = path.join(ROOT, "tests", "fixtures", "verification-kit");
const FEATURE_MAP = path.join(ROOT, "verification", "feature-map");
const PASSWORD = "super-secret-password";

/**
 * @param {object} [overrides]
 */
function scaffold(overrides = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "cos-verify-"));
  const repoRoot = path.join(root, "repo");
  const stateRoot = path.join(root, "runs");
  mkdirSync(path.join(repoRoot, ".next"), { recursive: true });
  writeFileSync(path.join(repoRoot, ".next", "BUILD_ID"), "test-build\n");
  mkdirSync(stateRoot);
  const state = {
    runId: "",
    signaled: null,
    browsed: 0,
    started: 0,
    alive: false,
    revisionHeader: "abc123",
    identity: null,
    commandOverride: "",
  };
  const server = createServer((req, response) => {
    if (req.url.startsWith("/api/health")) {
      const headers = { "content-type": "application/json" };
      if (state.revisionHeader) headers["x-conferenceos-revision"] = state.revisionHeader;
      if (req.method === "HEAD") {
        response.writeHead(200, headers);
        response.end();
        return;
      }
      response.writeHead(200, headers);
      response.end(JSON.stringify({ ok: true, status: "healthy" }));
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      '<html><body><main id="main-content"><h1 id="about-heading">About ConferenceOS</h1></main></body></html>',
    );
  });
  const ready = new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  return { root, repoRoot, stateRoot, state, server, ready, overrides };
}

/**
 * @param {Awaited<ReturnType<typeof scaffold>>} ctx
 * @param {number} port
 */
/**
 * @param {object} info
 */
function ownedCommand(info) {
  return [
    "node",
    path.join(info.repoRoot, "verification", "owned-server.mjs"),
    `--run-id=${info.runId}`,
    `--owner-id=${info.ownerId}`,
    `--revision=${info.revision}`,
    `--profile=${info.profileDir}`,
    `--port=${info.port}`,
  ].join(" ");
}

/**
 * @param {Awaited<ReturnType<typeof scaffold>>} ctx
 * @param {number} port
 */
function kitFor(ctx, port, overrides = {}) {
  const pid = 424242;
  return createKit({
    env: {},
    now: () => new Date("2026-10-08T00:51:00.000Z"),
    gitRevision: () => "abc123",
    allocatePort: async () => port,
    readCommand: (candidate) => {
      if (ctx.state.commandOverride) return ctx.state.commandOverride;
      return candidate === pid && ctx.state.identity ? ownedCommand(ctx.state.identity) : "next start";
    },
    listListenPids: () => (ctx.state.alive === true ? [pid] : []),
    parentPid: () => pid,
    processAlive: () => ctx.state.alive === true,
    signal: (signaled) => {
      ctx.state.signaled = signaled;
      ctx.state.alive = false;
    },
    sleep: async () => {},
    browse: async (input) => {
      ctx.state.browsed += 1;
      const artifactName = input.artifactName;
      const bytes = Buffer.from(`fake-png:${input.path}`);
      writeFileSync(path.join(input.evidenceDir, artifactName), bytes);
      return {
        ok: true,
        status: 200,
        engine: "chromium",
        version: "unit-test",
        mode: "headless",
        finalUrl: `${input.baseUrl}${input.path}`,
        title: "About",
        selectors: { "#main-content": 1 },
        artifactName,
        screenshotSha256: createHash("sha256").update(bytes).digest("hex"),
      };
    },
    startServer: async (info) => {
      ctx.state.started += 1;
      ctx.state.runId = info.runId;
      ctx.state.identity = info;
      ctx.state.alive = true;
      return { ok: true, pid };
    },
    ...ctx.overrides,
    ...overrides,
  });
}

/**
 * @param {ReturnType<typeof createKit>} kit
 * @param {Awaited<ReturnType<typeof scaffold>>} ctx
 * @param {object} [options]
 */
async function launchOwned(kit, ctx, options = {}) {
  const launched = await kit.launch({
    ownerId: "grok-2203",
    repoRoot: ctx.repoRoot,
    stateRoot: ctx.stateRoot,
    featureMapDir: FEATURE_MAP,
    ...options,
  });
  assert.equal(launched.ok, true, stableStringify(launched));
  return launched;
}

test("help is rich and its JSON is stable", async () => {
  const first = await runCli(["--help", "--json"]);
  const second = await runCli(["help", "--json"]);
  assert.equal(first.exitCode, 0);
  assert.equal(first.body, second.body);
  const payload = JSON.parse(first.body);
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.data.commands, [
    "cleanup",
    "doctor",
    "drive",
    "evidence",
    "feature-map",
    "launch",
    "proof",
  ]);
  const text = await runCli(["--help"]);
  assert.match(text.body, /--dry-run/);
  assert.match(text.body, /health-readiness/);
  assert.match(text.body, /--kill-by-name/);
  assert.match(text.body, /Production/);
  const spawned = spawnSync(process.execPath, ["verification/cli.mjs", "--help", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(spawned.status, 0, spawned.stderr);
  assert.equal(spawned.stdout, first.body);
});

test("the committed feature map matches its files and real routes", () => {
  const checked = validateFeatureMap(FEATURE_MAP);
  assert.deepEqual(checked.errors, []);
  assert.equal(checked.features["public-about"].entryPoints[0].path, "/about");
  assert.equal(checked.features["public-about"].entryPoints[0].kind, "ui");
  assert.equal(checked.features["health-readiness"].entryPoints[0].path, "/api/health");
  assert.equal(checked.features["health-readiness"].entryPoints[1].method, "HEAD");
  assert.equal(checked.features["public-about"].mutation, "read-only");
  assert.equal(checked.features["health-readiness"].mutation, "read-only");
});

test("feature map fails closed on malformed, missing, extra, and duplicate entries", () => {
  assert.ok(validateFeatureMap(path.join(FIXTURES, "malformed")).errors.includes("malformed-json"));
  assert.ok(validateFeatureMap(path.join(FIXTURES, "missing")).errors.includes("feature-missing"));
  assert.ok(validateFeatureMap(path.join(FIXTURES, "extra")).errors.includes("feature-extra"));
  assert.ok(validateFeatureMap(path.join(FIXTURES, "duplicate")).errors.includes("feature-duplicate"));
});

test("classifyTarget refuses Production markers and hosts without revealing the URL", () => {
  const productionUrl = `postgresql://app:${PASSWORD}@${PROD_ENDPOINT}.us-east-1.aws.neon.tech/neondb?sslmode=require`;
  const hidden = `postgresql://app:${PASSWORD}@127.0.0.1/neondb?host=${PROD_ENDPOINT}.us-east-1.aws.neon.tech`;
  const refused = classifyTarget({ env: { DATABASE_URL: productionUrl }, repoRoot: null });
  assert.equal(refused.ok, false);
  assert.equal(refused.database, "refused");
  assert.equal(JSON.stringify(refused).includes(PASSWORD), false);
  assert.equal(JSON.stringify(refused).includes(PROD_ENDPOINT.split("-").slice(0, -1).join("-")), false);
  const hiddenResult = classifyTarget({ env: { DATABASE_URL: hidden } });
  assert.equal(hiddenResult.ok, false);
  assert.equal(JSON.stringify(hiddenResult).includes(PASSWORD), false);
  const marked = classifyTarget({ env: { VERCEL_ENV: "production", ALLOW_PRODUCTION_DATABASE_URL: "1" } });
  assert.equal(marked.ok, false);
  const local = classifyTarget({
    env: { DATABASE_URL: "postgresql://app:local-only@127.0.0.1/conference_os" },
  });
  assert.equal(local.ok, true);
  assert.equal(local.database, "nonproduction");
  assert.equal(JSON.stringify(local).includes("local-only"), false);
  const unknown = classifyTarget({
    env: { DATABASE_URL: "postgresql://app:local-only@example.com/conference_os" },
  });
  assert.equal(unknown.ok, false);
});

test("an env file Production marker is refused and a shared port is not launched", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    writeFileSync(path.join(ctx.repoRoot, ".env"), "VERCEL_ENV=production\n");
    const kit = kitFor(ctx, port);
    const refused = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
    });
    assert.equal(refused.code, "production-target");
    assert.equal(ctx.state.started, 0);
    assert.equal(stableStringify(refused).includes("production\n"), false);

    rmSync(path.join(ctx.repoRoot, ".env"));
    const shared = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      port: 3111,
    });
    assert.equal(shared.code, "missing-isolation");
    assert.equal(ctx.state.started, 0);
    const root = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: os.tmpdir(),
    });
    assert.equal(root.code, "missing-isolation");
    const guessed = await kit.doctor({ repoRoot: ctx.repoRoot, stateRoot: ctx.stateRoot });
    assert.equal(guessed.code, "ambiguous-ownership");
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("proof drives the public page and health endpoint, then keeps evidence", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port);
    const proved = await kit.proof({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: FEATURE_MAP,
    });
    assert.equal(proved.ok, true, stableStringify(proved));
    const evidenceDir = proved.data.evidenceDir;
    for (const name of [
      "browser-about.png",
      "cleanup.json",
      "doctor.json",
      "drive-health-readiness.json",
      "drive-public-about.json",
      "index.json",
      "proof.json",
    ]) {
      assert.equal(readFileSync(path.join(evidenceDir, name), "utf8").length > 0, true, name);
    }
    assert.equal(proved.data.profileRemoved, true);
    assert.equal(ctx.state.browsed, 1);
    assert.equal(ctx.state.signaled, 424242);
    const health = JSON.parse(readFileSync(path.join(evidenceDir, "drive-health-readiness.json"), "utf8"));
    assert.equal(health.ok, true);
    assert.equal(health.data.observed.some((entry) => entry.path === "/api/health" && entry.method === "HEAD"), true);
    assert.equal(health.data.observed.every((entry) => entry.browser == null), true);
    const about = JSON.parse(readFileSync(path.join(evidenceDir, "drive-public-about.json"), "utf8"));
    const browser = about.data.observed.find((entry) => entry.browser).browser;
    assert.equal(browser.engine, "chromium");
    assert.equal(browser.version, "unit-test");
    assert.equal(browser.mode, "headless");
    assert.equal(browser.title, "About");
    assert.equal(browser.selectors["#main-content"], 1);
    assert.match(browser.finalUrl, /^http:\/\/127\.0\.0\.1:\d+\/about$/);
    const png = readFileSync(path.join(evidenceDir, browser.artifactName));
    assert.equal(createHash("sha256").update(png).digest("hex"), browser.screenshotSha256);
    const index = JSON.parse(readFileSync(path.join(evidenceDir, "index.json"), "utf8"));
    assert.equal(
      index.data.files.some((file) => file.name === "browser-about.png" && file.sha256 === browser.screenshotSha256),
      true,
    );
    const doctor = JSON.parse(readFileSync(path.join(evidenceDir, "doctor.json"), "utf8"));
    assert.equal(doctor.data.database, "unset");
    assert.equal(doctor.data.profile, "owned");
    assert.equal(doctor.data.listener, "checked");
    assert.equal(doctor.data.buildRevision, "abc123");
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("drive and evidence fail closed when doctor has not passed", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port);
    const launched = await launchOwned(kit, ctx);
    const driven = await kit.drive({
      ownerId: "grok-2203",
      runId: launched.runId,
      featureId: "public-about",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: FEATURE_MAP,
    });
    assert.equal(driven.code, "missing-doctor");
    assert.equal(ctx.state.browsed, 0);
    const recorded = kit.evidence({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
    });
    assert.equal(recorded.code, "missing-doctor");
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("destructive drive and evidence deletion require --dry-run and still do not run", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port);
    const launched = await launchOwned(kit, ctx);
    await kit.doctor({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: path.join(FIXTURES, "destructive"),
    });
    const refused = await kit.drive({
      ownerId: "grok-2203",
      runId: launched.runId,
      featureId: "wipe-data",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: path.join(FIXTURES, "destructive"),
    });
    assert.equal(refused.code, "destructive-without-dry-run");
    assert.equal(ctx.state.browsed, 0);
    const planned = await kit.drive({
      ownerId: "grok-2203",
      runId: launched.runId,
      featureId: "wipe-data",
      dryRun: true,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: path.join(FIXTURES, "destructive"),
    });
    assert.equal(planned.ok, true);
    assert.equal(planned.data.performed, false);
    assert.equal(ctx.state.browsed, 0);
    const evidenceDir = path.join(ctx.stateRoot, "grok-2203", launched.runId, "evidence");
    const before = readdirSync(evidenceDir).sort();
    const destroyed = await kit.cleanup({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      destroyEvidence: true,
    });
    assert.equal(destroyed.code, "destructive-without-dry-run");
    assert.deepEqual(readdirSync(evidenceDir).sort(), before);
    const dry = await kit.cleanup({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      destroyEvidence: true,
      dryRun: true,
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.data.performed, false);
    assert.deepEqual(readdirSync(evidenceDir).sort(), before);
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("cleanup refuses name kills, foreign paths, and evidence deletion plans", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port);
    const launched = await launchOwned(kit, ctx);
    ctx.state.alive = true;
    const named = await kit.cleanup({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      killByName: true,
    });
    assert.equal(named.code, "unsafe-cleanup");
    assert.equal(ctx.state.signaled, null);
    const runDir = path.join(ctx.stateRoot, "grok-2203", launched.runId);
    const evidenceDir = path.join(runDir, "evidence");
    assert.equal(assertCleanupPlanSafe({ killByName: true, delete: [] }, runDir, evidenceDir), "unsafe-cleanup");
    assert.equal(
      assertCleanupPlanSafe({ killByName: false, delete: [path.join(runDir, "..", "other")] }, runDir, evidenceDir),
      "unsafe-cleanup",
    );
    assert.equal(
      assertCleanupPlanSafe({ killByName: false, delete: [evidenceDir] }, runDir, evidenceDir),
      "missing-evidence-retention",
    );
    const mismatched = signalOwnedProcess({
      pid: 424242,
      runId: launched.runId,
      readCommand: () => "next-server (v16)",
      signal: () => {
        throw new Error("must not signal");
      },
    });
    assert.equal(mismatched.code, "ambiguous-ownership");
    assert.equal(commandOwnsRun("node owned-server.mjs --run-id=other", launched.runId), false);
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("doctor fails closed on ambiguous profile ownership and evidence rejects malformed JSON", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port);
    const launched = await launchOwned(kit, ctx);
    const runDir = path.join(ctx.stateRoot, "grok-2203", launched.runId);
    writeFileSync(path.join(runDir, "profile", "owner"), "someone-else\n");
    const checked = await kit.doctor({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: FEATURE_MAP,
    });
    assert.equal(checked.code, "ambiguous-ownership");
    writeFileSync(path.join(runDir, "evidence", "doctor.json"), "{");
    const recorded = kit.evidence({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
    });
    assert.equal(recorded.code, "malformed-json");
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("kit sources do not kill by process name", () => {
  const files = [
    path.join(ROOT, "verification", "cli.mjs"),
    path.join(ROOT, "verification", "owned-server.mjs"),
    ...readdirSync(path.join(ROOT, "verification", "lib")).map((name) => path.join(ROOT, "verification", "lib", name)),
  ];
  const source = files.map((file) => readFileSync(file, "utf8")).join("\n");
  assert.equal(/\b(?:pkill|killall)\b/.test(source.replace(/pkill\|killall/g, "")), false);
  assert.equal(parseArgs(["drive", "public-about", "--owner", "grok-2203"]).featureId, "public-about");
});

test("launch dry-run writes nothing and explicit production target starts nothing", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port);
    const dry = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      dryRun: true,
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.data.performed, false);
    assert.equal(ctx.state.started, 0);
    assert.equal(readdirSync(ctx.stateRoot).length, 0);
    const targeted = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      target: "production",
    });
    assert.equal(targeted.code, "production-target");
    assert.equal(ctx.state.started, 0);
    assert.equal(stableStringify(targeted).includes(PASSWORD), false);
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("Next dotenv inline comments are production markers and quoted hashes are not", async () => {
  const secret = "fake-review-secret-value";
  const commented = withEnvFiles({
    ".env.production.local": `VERCEL_ENV=production # inline comment\nGITHUB_TOKEN=${secret}\nCLERK_SECRET_KEY=${secret}\n`,
  });
  try {
    assert.deepEqual(ourMarkerValues(commented), nextMarkerValues(commented));
    assert.equal(ourMarkerValues(commented).VERCEL_ENV, "production");
    assert.equal(Object.hasOwn(ourMarkerValues(commented), "GITHUB_TOKEN"), false);
    const refused = classifyTarget({ env: {}, repoRoot: commented });
    assert.equal(refused.ok, false);
    assert.equal(JSON.stringify(refused).includes(secret), false);
    const before = process.env.VERCEL_ENV;
    readEffectiveEnvFileValues(commented, "production", {});
    assert.equal(process.env.VERCEL_ENV, before);
  } finally {
    rmSync(commented, { recursive: true, force: true });
  }

  const quoted = withEnvFiles({
    ".env.production.local": 'VERCEL_ENV="production # keep"\n',
  });
  try {
    assert.deepEqual(ourMarkerValues(quoted), nextMarkerValues(quoted));
    assert.equal(classifyTarget({ env: {}, repoRoot: quoted }).ok, true);
  } finally {
    rmSync(quoted, { recursive: true, force: true });
  }

  const shaped = withEnvFiles({
    ".env.production.local": "export NEXT_PUBLIC_APP_ENV=preview\nVERCEL_TARGET_ENV: prod\n",
    ".env.local": "TARGET=production\n",
    ".env": "COST=pre$$post\nVERCEL_ENV=${COST}\n",
  });
  try {
    assert.deepEqual(ourMarkerValues(shaped), nextMarkerValues(shaped));
    assert.equal(classifyTarget({ env: {}, repoRoot: shaped }).ok, false);
  } finally {
    rmSync(shaped, { recursive: true, force: true });
  }

  const precedence = withEnvFiles({
    ".env.production.local": "VERCEL_ENV=preview\n",
    ".env": "VERCEL_ENV=production\nDATABASE_URL=postgres://user:secret-db-pass@127.0.0.1/conference_os\n",
  });
  try {
    assert.deepEqual(ourMarkerValues(precedence), nextMarkerValues(precedence));
    assert.equal(ourMarkerValues(precedence).VERCEL_ENV, "preview");
    const localDb = classifyTarget({ env: {}, repoRoot: precedence });
    assert.equal(localDb.database, "nonproduction");
    assert.equal(JSON.stringify(localDb).includes("secret-db-pass"), false);
    const won = { VERCEL_ENV: "preview" };
    assert.deepEqual(ourMarkerValues(precedence, won), nextMarkerValues(precedence, won));
    assert.equal(classifyTarget({ env: won, repoRoot: precedence }).ok, true);
  } finally {
    rmSync(precedence, { recursive: true, force: true });
  }
});

test("an inline production comment refuses launch and a stale header does not count as current", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    writeFileSync(
      path.join(ctx.repoRoot, ".env.production.local"),
      "VERCEL_ENV=production # inline comment\nGITHUB_TOKEN=fake-review-secret-value\n",
    );
    const kit = kitFor(ctx, port);
    const commented = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
    });
    assert.equal(commented.code, "production-target");
    assert.equal(ctx.state.started, 0);
    assert.equal(stableStringify(commented).includes("fake-review-secret-value"), false);
    rmSync(path.join(ctx.repoRoot, ".env.production.local"));

    ctx.state.revisionHeader = "";
    const unstamped = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
    });
    assert.equal(unstamped.code, "stale-build");
    assert.equal(ctx.state.started, 1);
    assert.equal(ctx.state.signaled, 424242);
    assert.equal(existsSync(path.join(ctx.stateRoot, "grok-2203", unstamped.runId, "manifest.json")), false);

    ctx.state.signaled = null;
    ctx.state.revisionHeader = "abc123";
    const launched = await launchOwned(kit, ctx);
    ctx.state.revisionHeader = "ffffffffffffffffffffffffffffffffffffffff";
    const stale = await kit.doctor({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: FEATURE_MAP,
    });
    assert.equal(stale.code, "stale-build");
    assert.equal(stale.data.buildRevision, "ffffffffffffffffffffffffffffffffffffffff");
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("cleanup does not signal a same-run pid with a different owner", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port);
    const launched = await launchOwned(kit, ctx);
    ctx.state.commandOverride = ownedCommand(ctx.state.identity).replace(
      "--owner-id=grok-2203",
      "--owner-id=other-owner",
    );
    const cleaned = await kit.cleanup({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
    });
    assert.equal(cleaned.code, "ambiguous-ownership");
    assert.equal(ctx.state.signaled, null);
    assert.equal(existsSync(path.join(ctx.stateRoot, "grok-2203", launched.runId, "profile")), true);
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("signaling requires owner, run, revision, profile, executable, and the listening pid", () => {
  const identity = {
    pid: 424242,
    runId: "run-1",
    ownerId: "grok-2203",
    revision: "abc123",
    profile: "/tmp/owned-profile",
    port: 43210,
    executable: "/repo/verification/owned-server.mjs",
  };
  const good = [
    "node",
    identity.executable,
    `--run-id=${identity.runId}`,
    `--owner-id=${identity.ownerId}`,
    `--revision=${identity.revision}`,
    `--profile=${identity.profile}`,
    `--port=${identity.port}`,
  ].join(" ");
  let calls = 0;
  const signal = () => {
    calls += 1;
  };
  const probes = {
    ...identity,
    processAlive: () => true,
    listListenPids: () => [identity.pid],
    parentPid: () => identity.pid,
    readCommand: () => good.replace("--owner-id=grok-2203", "--owner-id=other-owner"),
    signal,
  };
  assert.equal(signalOwnedProcess(probes).code, "ambiguous-ownership");
  assert.equal(signalOwnedProcess({ ...probes, processAlive: () => false, listListenPids: () => [identity.pid] }).code, "ambiguous-ownership");
  assert.equal(signalOwnedProcess({ ...probes, processAlive: () => false, listListenPids: () => [], readCommand: () => good }).code, "exited");
  assert.equal(calls, 0);
  assert.equal(signalOwnedProcess({ ...probes, readCommand: () => good }).ok, true);
  assert.equal(calls, 1);
  assert.equal(commandOwnsRun(good, "run-1"), true);
});

test("a symlink to a shared root is not an owned state directory", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port);
    const alias = path.join(ctx.root, "alias-tmp");
    symlinkSync(os.tmpdir(), alias);
    const shared = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: alias,
    });
    assert.equal(shared.code, "missing-isolation");
    assert.equal(ctx.state.started, 0);

    const repoAlias = path.join(ctx.root, "alias-repo");
    symlinkSync(ctx.repoRoot, repoAlias);
    const repo = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: repoAlias,
    });
    assert.equal(repo.code, "missing-isolation");

    const missing = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: path.join(ctx.root, "missing-parent", "runs"),
    });
    assert.equal(missing.code, "missing-isolation");

    const broken = path.join(ctx.root, "broken-link");
    symlinkSync(path.join(ctx.root, "does-not-exist"), broken);
    const ambiguous = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: broken,
    });
    assert.equal(ambiguous.code, "missing-isolation");
    assert.equal(ctx.state.started, 0);

    const traversal = await kit.launch({
      ownerId: "grok-2203",
      repoRoot: ctx.repoRoot,
      stateRoot: `${ctx.stateRoot}/../outside`,
    });
    assert.equal(traversal.code, "missing-isolation");

    const launched = await launchOwned(kit, ctx);
    const outside = path.join(ctx.root, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "canary"), "keep");
    const runDir = path.join(ctx.stateRoot, "grok-2203", launched.runId);
    symlinkSync(outside, path.join(runDir, "alias"));
    assert.equal(
      assertCleanupPlanSafe(
        { killByName: false, delete: [path.join(runDir, "alias")] },
        runDir,
        path.join(runDir, "evidence"),
      ),
      "unsafe-cleanup",
    );
    assert.equal(readFileSync(path.join(outside, "canary"), "utf8"), "keep");
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("redact strips compound secret assignments and does not keep the value", () => {
  const secret = "fake-review-secret-value";
  const token = "ghp_fake_review_token_value";
  const text = [
    `CLERK_SECRET_KEY=${secret}`,
    `github_token=${token}`,
    "Authorization: Bearer super-secret-token",
    "Cookie: session=secret-cookie-value",
    "DATABASE_URL=postgres://user:secret-db-pass@example.com/neondb",
    "api_key: 'abcd-secret-key'",
    "password=hunter2",
    "PRIVATE_KEY=line-private-key-value",
    "-----BEGIN PRIVATE KEY-----\nabc-private-key-block\n-----END PRIVATE KEY-----",
  ].join("\n");
  const out = redact(text);
  for (const leaked of [secret, token, "super-secret-token", "secret-cookie-value", "secret-db-pass", "abcd-secret-key", "hunter2", "line-private-key-value", "abc-private-key-block"]) {
    assert.equal(out.includes(leaked), false, leaked);
  }
  assert.match(out, /CLERK_SECRET_KEY=\[redacted\]/);
  assert.match(out, /github_token=\[redacted\]/);
  assert.equal(isSensitiveKey("status"), false);
  assert.equal(isSensitiveKey("GITHUB_TOKEN"), true);
  const encoded = stableStringify({ CLERK_SECRET_KEY: secret, ok: true });
  assert.equal(encoded.includes(secret), false);
  assert.equal(encoded.includes("CLERK_SECRET_KEY"), false);
  assert.match(encoded, /"ok": true/);
});

test("feature contracts reject unknown keys, partial harnesses, and empty success", () => {
  const validDir = mapDir(validFeature());
  try {
    assert.deepEqual(validateFeatureMap(validDir).errors, []);
  } finally {
    rmSync(validDir, { recursive: true, force: true });
  }

  const partial = mapDir({
    id: "partial",
    drive: "node verification/cli.mjs drive partial",
    success: {},
    unexpected: true,
  });
  try {
    assert.ok(validateFeatureMap(partial).errors.includes("malformed-json"));
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }

  const cases = [
    validFeature({ unexpected: true }),
    validFeature({ success: {} }),
    validFeature({ harness: { drive: "node verification/cli.mjs drive partial --json" } }),
    validFeature({ success: { httpStatus: 201 } }),
    validFeature({ success: { httpStatus: 200, ui: "seen" } }),
    validFeature({
      entryPoints: [
        {
          kind: "ui",
          method: "GET",
          path: "/about",
          description: "UI entry without a success ui string.",
          expect: { httpStatus: 200, bodyIncludes: ["id=\"main-content\""] },
        },
      ],
      success: { httpStatus: 200, bodyIncludes: ["id=\"main-content\""] },
    }),
  ];
  for (const feature of cases) {
    const dir = mapDir(feature);
    try {
      assert.ok(validateFeatureMap(dir).errors.includes("malformed-json"), JSON.stringify(feature.success));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const indexed = mapDir(validFeature());
  try {
    const indexPath = path.join(indexed, "index.json");
    const index = JSON.parse(readFileSync(indexPath, "utf8"));
    index.note = "not allowed";
    writeFileSync(indexPath, JSON.stringify(index));
    assert.ok(validateFeatureMap(indexed).errors.includes("malformed-json"));
  } finally {
    rmSync(indexed, { recursive: true, force: true });
  }
});

test("evidence --json returns one object when an entry is a directory", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port);
    const launched = await launchOwned(kit, ctx);
    const checked = await kit.doctor({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: FEATURE_MAP,
    });
    assert.equal(checked.ok, true, stableStringify(checked));
    const evidenceDir = path.join(ctx.stateRoot, "grok-2203", launched.runId, "evidence");
    mkdirSync(path.join(evidenceDir, "nested-artifact"));
    const recorded = kit.evidence({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
    });
    assert.equal(recorded.code, "evidence-unreadable");
    assert.equal(stableStringify(recorded).includes("EISDIR"), false);
    assert.equal(recorded.data.remediation.includes("directory"), true);
    const spawned = spawnSync(
      process.execPath,
      [
        "verification/cli.mjs",
        "evidence",
        "--owner",
        "grok-2203",
        "--run",
        launched.runId,
        "--state-root",
        ctx.stateRoot,
        "--repo-root",
        ctx.repoRoot,
        "--json",
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(spawned.status, 1, spawned.stderr);
    assert.equal(spawned.stderr.includes("EISDIR"), false);
    assert.equal(spawned.stderr.includes("    at "), false);
    const payload = JSON.parse(spawned.stdout);
    assert.equal(payload.code, "evidence-unreadable");
    assert.equal(payload.ok, false);
    assert.equal(JSON.stringify(payload).includes(PASSWORD), false);
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("an HTTP response alone does not prove the UI drive", async () => {
  const ctx = scaffold();
  const port = await ctx.ready;
  try {
    const kit = kitFor(ctx, port, {
      browse: async () => {
        ctx.state.browsed += 1;
        return { ok: true, status: 200 };
      },
    });
    const launched = await launchOwned(kit, ctx);
    const checked = await kit.doctor({
      ownerId: "grok-2203",
      runId: launched.runId,
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: FEATURE_MAP,
    });
    assert.equal(checked.ok, true, stableStringify(checked));
    const driven = await kit.drive({
      ownerId: "grok-2203",
      runId: launched.runId,
      featureId: "public-about",
      repoRoot: ctx.repoRoot,
      stateRoot: ctx.stateRoot,
      featureMapDir: FEATURE_MAP,
    });
    assert.equal(driven.code, "missing-prerequisite");
    assert.match(driven.messages.join("\n"), /HTTP/);
    assert.equal(stableStringify(driven).includes("screenshotSha256"), false);
    assert.equal(ctx.state.browsed, 1);
  } finally {
    ctx.server.close();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

/**
 * @param {Record<string, string>} files
 */
function withEnvFiles(files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cos-env-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  return dir;
}

/**
 * @param {string} dir
 * @param {Record<string, string>} [env]
 */
function ourMarkerValues(dir, env = {}) {
  const loaded = readEffectiveEnvFileValues(dir, "production", env);
  assert.equal(loaded.ok, true, loaded.error);
  return loaded.values;
}

/**
 * @param {string} dir
 * @param {Record<string, string>} [extraEnv]
 */
function nextMarkerValues(dir, extraEnv = {}) {
  const script = `
    const { loadEnvConfig } = require("@next/env");
    const silent = { error() {}, info() {}, warn() {} };
    const loaded = loadEnvConfig(process.env.KIT_ENV_DIR, false, silent, true);
    const parsed = loaded.parsedEnv || {};
    const keys = ["VERCEL_ENV", "NEXT_PUBLIC_APP_ENV", "VERCEL_TARGET_ENV", "DATABASE_URL"];
    const out = {};
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(parsed, key)) out[key] = parsed[key];
    }
    process.stdout.write(JSON.stringify(out));
  `;
  const spawned = spawnSync(process.execPath, ["-e", script], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      KIT_ENV_DIR: dir,
      ...extraEnv,
    },
  });
  assert.equal(spawned.status, 0, spawned.stderr);
  return JSON.parse(spawned.stdout);
}

/**
 * @param {object} [overrides]
 */
function validFeature(overrides = {}) {
  return {
    id: "partial",
    title: "Partial",
    summary: "A contract used to prove schema rejection.",
    subFeatures: ["one"],
    entryPoints: [
      {
        kind: "http",
        method: "GET",
        path: "/partial",
        description: "Fixture entry.",
        expect: { httpStatus: 200 },
      },
    ],
    harness: {
      launch: "node verification/cli.mjs launch --owner <owner-id> --json",
      doctor: "node verification/cli.mjs doctor --owner <owner-id> --run <run-id> --json",
      drive: "node verification/cli.mjs drive partial --owner <owner-id> --run <run-id> --json",
      evidence: "node verification/cli.mjs evidence --owner <owner-id> --run <run-id> --json",
      cleanup: "node verification/cli.mjs cleanup --owner <owner-id> --run <run-id> --json",
    },
    success: { httpStatus: 200 },
    endState: "Observed.",
    preconditions: ["doctor passed"],
    gotchas: ["Fixture only."],
    mutation: "read-only",
    ...overrides,
  };
}

/**
 * @param {object} feature
 */
function mapDir(feature) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cos-map-"));
  const id = typeof feature.id === "string" ? feature.id : "partial";
  writeFileSync(path.join(dir, "index.json"), JSON.stringify({ version: 1, features: [id] }));
  writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(feature));
  return dir;
}
