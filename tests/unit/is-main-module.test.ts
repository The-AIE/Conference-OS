/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sensors for #1514 and #1515: symlink-safe isMainModule, adopted by the
 * five pathToFileURL(path.resolve(process.argv[1])) CLI guards, the two
 * ATA importers extracted from PR #1512, and the three remaining idiom
 * families in #1515 (resolve===fileURLToPath, file://${argv[1]}, and
 * argv[1] endsWith/includes basename).
 *
 * Discriminator is output, never exit status — the broken idiom exits 0
 * having printed nothing. Mutation 4 (one-sided realpath) must turn the
 * --preserve-symlinks-main case red.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isMainModule } from "../../scripts/lib/is-main.mjs";

const ROOT = path.resolve(__dirname, "../..");

const ADOPTED = [
  "scripts/check-freeze-window.mjs",
  "scripts/resolve-deployment-database-url.mjs",
  "scripts/promote-install.mjs",
  "scripts/rehearse-install-upgrade.mjs",
  "scripts/neon-rehearsal-rollback.mjs",
  "scripts/import-ata-2025.mjs",
  "scripts/import-ata-2026-sessions.mjs",
  "scripts/agent-mutation-proof-execute.mjs",
  // #1515 family B
  "scripts/detect-e2e-paths.mjs",
  "scripts/check-active-work.mjs",
  "scripts/migration-immutability-guard.mjs",
  "scripts/detect-schema-paths.mjs",
  "scripts/ci-e2e-required.mjs",
  "scripts/vercel-auto-create-guard.mjs",
  "scripts/clerk-authz-ci-preflight.mjs",
  "scripts/check-bootstrap-docs.mjs",
  "scripts/agent-preflight.mjs",
  "scripts/merge-cadence-report.mjs",
  "scripts/lint-workflows.mjs",
  "scripts/agent-dispatch-packet.mjs",
  "scripts/audit-merges.mjs",
  "scripts/check-dco.mjs",
  "scripts/ata-preview-rule.mjs",
  "scripts/generate-status.mjs",
  "scripts/clerk-import-boundary.mjs",
  "scripts/migration-lint.mjs",
  "scripts/apply-production-migrations.mjs",
  "scripts/plan-session-image-batch.ts",
  // #1515 family C
  "scripts/check-stale-test-dates.mjs",
  "scripts/audit-check.mjs",
  "scripts/scale-bar-check.mjs",
  "scripts/request-devin-review.mjs",
  // #1515 family D
  "scripts/sync-ai-space-jam-portraits.ts",
  "scripts/dedupe-virtual-registration-session-email.ts",
  "scripts/import-eventbrite-attendees.ts",
  "scripts/seed-ai-space-jam.ts",
  "scripts/seed-demo.ts",
  "scripts/backfill-crm-kernel-p1.ts",
  "scripts/backfill-field-encryption.ts",
  "scripts/neon-rehearsal-cow-guard.mjs",
  "scripts/backfill-slack-webhook-encryption.ts",
  "scripts/backfill-org-partner-contacts.ts",
  "scripts/seed-demo-virtual-replays.ts",
  "scripts/seed-homepage-sections.ts",
  "scripts/backfill-site-integration-settings.ts",
  "scripts/backfill-speaker-applicant.ts",
] as const;

const CLI_HELP = [
  {
    file: "check-freeze-window.mjs",
    distinctive: "freeze:live-event",
  },
  {
    file: "resolve-deployment-database-url.mjs",
    distinctive: "resolve-deployment-database-url",
  },
  {
    file: "promote-install.mjs",
    distinctive: "promote-install",
  },
  {
    file: "rehearse-install-upgrade.mjs",
    distinctive: "rehearse-install-upgrade",
  },
  {
    file: "neon-rehearsal-rollback.mjs",
    distinctive: "rehearsal-rollback",
  },
] as const;

function readRepoFile(...parts: string[]): string {
  return fs.readFileSync(path.join(ROOT, ...parts), "utf8");
}

function listMjsFiles(dir: string): string[] {
  return listScriptFiles(dir, [".mjs"]);
}

function listScriptFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listScriptFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function spawnHelp(scriptPath: string) {
  return spawnSync(process.execPath, [scriptPath, "--help"], {
    encoding: "utf8",
    timeout: 15_000,
  });
}

function trySymlinkRepo(
  ctx: { skip: () => void },
  tmp: string,
  target: string
): boolean {
  try {
    fs.symlinkSync(fs.realpathSync(target), path.join(tmp, "repo"));
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      ctx.skip();
      return false;
    }
    throw err;
  }
}

describe("isMainModule", () => {
  let savedArgv1: string | undefined;
  let fixtureDir: string;
  let fixturePath: string;
  let otherPath: string;
  let fixtureUrl: string;

  beforeEach(() => {
    savedArgv1 = process.argv[1];
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "is-main-fix-"));
    fixturePath = path.join(fixtureDir, "entry.mjs");
    otherPath = path.join(fixtureDir, "other.mjs");
    fs.writeFileSync(fixturePath, "export {}\n");
    fs.writeFileSync(otherPath, "export {}\n");
    // Realpath so metaUrl matches default-Node import.meta.url (macOS
    // /var is a symlink to /private/var). argv[1] is still a distinct string.
    fixturePath = fs.realpathSync(fixturePath);
    otherPath = fs.realpathSync(otherPath);
    fixtureUrl = pathToFileURL(fixturePath).href;
  });

  afterEach(() => {
    if (savedArgv1 === undefined) {
      delete process.argv[1];
    } else {
      process.argv[1] = savedArgv1;
    }
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  });

  it("returns false when argv[1] is absent", () => {
    delete process.argv[1];
    expect(process.argv[1]).toBeUndefined();
    expect(isMainModule(fixtureUrl)).toBe(false);
  });

  it("returns false when argv[1] does not exist (ENOENT)", () => {
    const missing = path.join(fixtureDir, "does-not-exist.mjs");
    expect(fs.existsSync(missing)).toBe(false);
    process.argv[1] = missing;
    expect(isMainModule(fixtureUrl)).toBe(false);
  });

  it("returns false when argv[1] has a non-directory component mid-path (ENOTDIR)", () => {
    process.argv[1] = path.join(otherPath, "child.mjs");
    expect(isMainModule(fixtureUrl)).toBe(false);
  });

  it("returns true for a direct invocation (relative argv, absolute metaUrl)", () => {
    const nested = path.join(fixtureDir, "sub");
    fs.mkdirSync(nested);
    // path.join collapses `..`; concatenate so argv is a distinct string
    // from the absolute fixture path used to build metaUrl.
    process.argv[1] =
      nested + path.sep + ".." + path.sep + "entry.mjs";
    expect(process.argv[1]).not.toBe(fixturePath);
    expect(isMainModule(fixtureUrl)).toBe(true);
  });

  it("returns true when invoked through a symlinked parent", (ctx) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "is-main-sym-"));
    try {
      if (!trySymlinkRepo(ctx, tmp, fixtureDir)) return;
      const argvPath = path.join(tmp, "repo", "entry.mjs");
      expect(argvPath).not.toBe(fs.realpathSync(argvPath));
      process.argv[1] = argvPath;
      expect(isMainModule(fixtureUrl)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("returns false when argv[1] is a different existing file", () => {
    process.argv[1] = otherPath;
    expect(isMainModule(fixtureUrl)).toBe(false);
  });

  it("treats --preserve-symlinks-main shape as main (unresolved metaUrl, real argv[1])", (ctx) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "is-main-psm-"));
    try {
      if (!trySymlinkRepo(ctx, tmp, fixtureDir)) return;
      const symlinkPath = path.join(tmp, "repo", "entry.mjs");
      expect(symlinkPath).not.toBe(fs.realpathSync(symlinkPath));
      const unresolvedUrl = pathToFileURL(symlinkPath).href;
      expect(unresolvedUrl).not.toBe(fixtureUrl);
      process.argv[1] = fs.realpathSync(fixturePath);
      expect(isMainModule(unresolvedUrl)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rethrows argv-side errors other than ENOENT/ENOTDIR (ELOOP)", () => {
    const loopA = path.join(fixtureDir, "loop-a");
    const loopB = path.join(fixtureDir, "loop-b");
    fs.symlinkSync(loopB, loopA);
    fs.symlinkSync(loopA, loopB);
    process.argv[1] = loopA;
    expect(() => isMainModule(fixtureUrl)).toThrow();
    try {
      fs.realpathSync(loopA);
      throw new Error("expected ELOOP from circular symlink");
    } catch (err) {
      expect((err as NodeJS.ErrnoException).code).toBe("ELOOP");
    }
    try {
      isMainModule(fixtureUrl);
      throw new Error("expected isMainModule to rethrow");
    } catch (err) {
      expect((err as NodeJS.ErrnoException).code).toBe("ELOOP");
    }
  });

  it("rethrows argv-side EACCES when a directory is unreadable", () => {
    const blockedDir = path.join(fixtureDir, "blocked");
    fs.mkdirSync(blockedDir);
    const blockedFile = path.join(blockedDir, "secret.mjs");
    fs.writeFileSync(blockedFile, "export {}\n");
    fs.chmodSync(blockedDir, 0);
    try {
      let probeCode: string | undefined;
      try {
        fs.realpathSync(blockedFile);
      } catch (err) {
        probeCode = (err as NodeJS.ErrnoException).code;
      }
      if (probeCode !== "EACCES") {
        // Could not produce EACCES without root; ELOOP covers rethrow.
        return;
      }
      process.argv[1] = blockedFile;
      expect(() => isMainModule(fixtureUrl)).toThrow();
      try {
        isMainModule(fixtureUrl);
        throw new Error("expected isMainModule to rethrow");
      } catch (err) {
        expect((err as NodeJS.ErrnoException).code).toBe("EACCES");
      }
    } finally {
      fs.chmodSync(blockedDir, 0o700);
    }
  });
});

describe("CLI entry-point guards via a symlinked parent (#1514)", () => {
  function expectSymlinkedHelpMatchesDirect(
    ctx: { skip: () => void },
    file: string,
    distinctive: string
  ) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "is-main-cli-"));
    try {
      if (!trySymlinkRepo(ctx, tmp, ROOT)) return;
      const scriptPath = path.join(tmp, "repo", "scripts", file);
      expect(scriptPath).not.toBe(fs.realpathSync(scriptPath));
      const viaSymlink = spawnHelp(scriptPath);
      const direct = spawnHelp(path.join(ROOT, "scripts", file));
      expect(viaSymlink.stderr).toBe("");
      expect(direct.stderr).toBe("");
      expect(viaSymlink.stdout.length).toBeGreaterThan(0);
      expect(viaSymlink.stdout).toContain("Usage:");
      expect(viaSymlink.stdout).toContain(distinctive);
      expect(viaSymlink.stdout).toBe(direct.stdout);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  it(
    "symlinked-parent --help of check-freeze-window.mjs prints the same stdout as a direct invocation",
    (ctx) => {
      expectSymlinkedHelpMatchesDirect(
        ctx,
        CLI_HELP[0].file,
        CLI_HELP[0].distinctive
      );
    },
    15_000
  );

  it(
    "symlinked-parent --help of resolve-deployment-database-url.mjs prints the same stdout as a direct invocation",
    (ctx) => {
      expectSymlinkedHelpMatchesDirect(
        ctx,
        CLI_HELP[1].file,
        CLI_HELP[1].distinctive
      );
    },
    15_000
  );

  it(
    "symlinked-parent --help of promote-install.mjs prints the same stdout as a direct invocation",
    (ctx) => {
      expectSymlinkedHelpMatchesDirect(
        ctx,
        CLI_HELP[2].file,
        CLI_HELP[2].distinctive
      );
    },
    15_000
  );

  it(
    "symlinked-parent --help of rehearse-install-upgrade.mjs prints the same stdout as a direct invocation",
    (ctx) => {
      expectSymlinkedHelpMatchesDirect(
        ctx,
        CLI_HELP[3].file,
        CLI_HELP[3].distinctive
      );
    },
    15_000
  );

  it(
    "symlinked-parent --help of neon-rehearsal-rollback.mjs prints the same stdout as a direct invocation",
    (ctx) => {
      expectSymlinkedHelpMatchesDirect(
        ctx,
        CLI_HELP[4].file,
        CLI_HELP[4].distinctive
      );
    },
    15_000
  );
});

describe("isMainModule adoption (#1514)", () => {
  it("each of the adopted files imports from ./lib/is-main.mjs", () => {
    for (const rel of ADOPTED) {
      const src = readRepoFile(rel);
      expect(
        src.includes('from "./lib/is-main.mjs"') ||
          src.includes("from './lib/is-main.mjs'"),
        `${rel} must import ./lib/is-main.mjs`
      ).toBe(true);
    }
  });

  it("agent-mutation-proof-execute.mjs has no local function isMainModule declaration", () => {
    const src = readRepoFile("scripts/agent-mutation-proof-execute.mjs");
    expect(src).not.toMatch(/function\s+isMainModule\b/);
    expect(
      src.includes('from "./lib/is-main.mjs"') ||
        src.includes("from './lib/is-main.mjs'")
    ).toBe(true);
  });

  it("scripts/**/*.mjs has zero pathToFileURL(path.resolve(process.argv[1])) outside the helper", () => {
    const helper = path.resolve(ROOT, "scripts/lib/is-main.mjs");
    const hits: string[] = [];
    for (const file of listMjsFiles(path.join(ROOT, "scripts"))) {
      if (path.resolve(file) === helper) continue;
      if (file.endsWith(".test.mjs")) continue;
      const src = fs.readFileSync(file, "utf8");
      if (src.includes("pathToFileURL(path.resolve(process.argv[1]))")) {
        hits.push(path.relative(ROOT, file));
      }
    }
    expect(hits).toEqual([]);
  });
});

const FAMILY_B_RE =
  /(?:path\.)?resolve\(\s*process\.argv\[1\]\s*\)\s*===\s*(?:(?:path\.)?resolve\(\s*)?fileURLToPath\(\s*import\.meta\.url\s*\)|fileURLToPath\(\s*import\.meta\.url\s*\)\s*===\s*(?:path\.)?resolve\(\s*process\.argv\[1\]\s*\)/;

const FAMILY_C_RE =
  /import\.meta\.url\s*===\s*`file:\/\/\$\{process\.argv\[1]\}`|`file:\/\/\$\{process\.argv\[1]\}`\s*===\s*import\.meta\.url/;

const FAMILY_D_RE =
  /process\.argv\[1\]\s*\??\s*\.\s*(?:endsWith|includes)\s*\(/;

type SpawnCase = {
  file: string;
  args?: string[];
  input?: string;
  distinctive: string;
  timeoutMs?: number;
  runner?: "node" | "tsx";
};

const CLI_1515: SpawnCase[] = [
  {
    file: "detect-e2e-paths.mjs",
    input: "README.md\n",
    distinctive: "e2e=",
  },
  {
    file: "detect-schema-paths.mjs",
    input: "README.md\n",
    distinctive: "schema=",
  },
  {
    file: "ci-e2e-required.mjs",
    distinctive: "build-e2e-required rejected",
  },
  {
    file: "check-active-work.mjs",
    distinctive: "GITHUB_EVENT_PATH is required",
  },
  {
    file: "clerk-authz-ci-preflight.mjs",
    distinctive: "AUTHZ_REQUIRE_REAL_CLERK",
  },
  {
    file: "check-bootstrap-docs.mjs",
    distinctive: "[bootstrap-docs]",
  },
  {
    file: "agent-preflight.mjs",
    args: ["--help"],
    distinctive: "agent-preflight.mjs",
  },
  {
    file: "vercel-auto-create-guard.mjs",
    distinctive: "Vercel auto-create guard",
  },
  {
    file: "clerk-import-boundary.mjs",
    distinctive: "Clerk import boundary",
  },
  {
    file: "check-dco.mjs",
    distinctive: "Usage: node scripts/check-dco.mjs",
  },
  {
    file: "migration-immutability-guard.mjs",
    args: ["--help"],
    distinctive: "Usage: node scripts/migration-immutability-guard.mjs",
  },
  {
    file: "migration-lint.mjs",
    args: ["--help"],
    distinctive: "Usage: node scripts/migration-lint.mjs",
  },
  {
    file: "check-stale-test-dates.mjs",
    distinctive: "[stale-test-dates]",
  },
  {
    file: "neon-rehearsal-cow-guard.mjs",
    distinctive: "usage: neon-rehearsal-cow-guard.mjs",
  },
  {
    file: "merge-cadence-report.mjs",
    args: ["--help"],
    distinctive: "Usage: node scripts/merge-cadence-report.mjs",
  },
  {
    file: "agent-dispatch-packet.mjs",
    args: ["--help"],
    distinctive: "agent-dispatch-packet.mjs",
  },
  {
    file: "audit-merges.mjs",
    args: ["--help"],
    distinctive: "Usage: node scripts/audit-merges.mjs",
  },
  {
    file: "plan-session-image-batch.ts",
    args: ["--help"],
    distinctive: "plan-session-image-batch.ts",
    runner: "tsx",
  },
  {
    file: "seed-homepage-sections.ts",
    args: ["--help"],
    distinctive: "seed-homepage-sections.ts",
    runner: "tsx",
  },
];

function combinedOutput(result: { stdout: string; stderr: string }): string {
  return `${result.stdout}${result.stderr}`;
}

// The runner injects GITHUB_EVENT_PATH, GITHUB_TOKEN, GITHUB_REPOSITORY,
// RUNNER_*, ACTIONS_*, CI, etc. Several of the guard scripts key on that ambient
// Actions context and, when it is present, parse the real event / make network
// calls instead of printing the deterministic "missing required input" message
// that is this test's discriminator. That made the suite green on a developer
// laptop (no such vars) and red on the runner. Strip the CI/Actions context so
// both the symlinked and direct runs observe the same no-context first-guard
// behavior everywhere.
function hermeticEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key.startsWith("GITHUB_") ||
      key.startsWith("RUNNER_") ||
      key.startsWith("ACTIONS_")
    ) {
      delete env[key];
    }
  }
  delete env.CI;
  delete env.GH_TOKEN;
  delete env.AUTHZ_REQUIRE_REAL_CLERK;
  // These are not injected by the current Vitest jobs, but they are the same
  // ambient-context class: if a future CI config surfaced them into the quality
  // job they would flip a guard script's discriminator (ci-e2e-required.mjs off
  // its "rejected" path; the Clerk preflight onto its success path). Clear them
  // too so the helper stays universally deterministic regardless of job env.
  delete env.PATH_DETECTION_RESULT;
  delete env.E2E_REQUIRED;
  delete env.E2E_RESULT;
  delete env.CLERK_SECRET_KEY;
  delete env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  return env;
}

function spawnCli(
  scriptPath: string,
  args: string[],
  opts: { input?: string; timeoutMs?: number; runner?: "node" | "tsx" } = {}
) {
  const runner =
    opts.runner === "tsx"
      ? path.join(ROOT, "node_modules", ".bin", "tsx")
      : process.execPath;
  return spawnSync(runner, [scriptPath, ...args], {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 15_000,
    input: opts.input,
    cwd: ROOT,
    env: hermeticEnv(),
  });
}

// A parameterized registration needs a title the test-integrity sensor can
// compare statically, so these cases run through `it.each`. Probe the symlink
// permission once at collection time and gate the whole registration with
// `it.skipIf`, so a sandbox that forbids symlinks marks these cases SKIPPED —
// never silently passes them. (A bare early return inside the body would report
// green without spawning or asserting anything: a false gate signal.)
let symlinkPermission: boolean | undefined;
function canSymlinkRepo(): boolean {
  if (symlinkPermission !== undefined) return symlinkPermission;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "is-main-1515-probe-"));
  try {
    fs.symlinkSync(fs.realpathSync(ROOT), path.join(tmp, "repo"));
    symlinkPermission = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EPERM" && code !== "EACCES") throw err;
    symlinkPermission = false;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return symlinkPermission;
}

describe("CLI entry-point guards via a symlinked parent (#1515)", () => {
  function expectSymlinkedRunMatchesDirect(spec: SpawnCase) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "is-main-1515-"));
    try {
      fs.symlinkSync(fs.realpathSync(ROOT), path.join(tmp, "repo"));
      const scriptPath = path.join(tmp, "repo", "scripts", spec.file);
      expect(scriptPath).not.toBe(fs.realpathSync(scriptPath));
      const args = spec.args ?? [];
      const viaSymlink = spawnCli(scriptPath, args, spec);
      const direct = spawnCli(path.join(ROOT, "scripts", spec.file), args, spec);
      const viaOut = combinedOutput(viaSymlink);
      const directOut = combinedOutput(direct);
      // Discriminator is output, never exit status. Node's NO_COLOR/FORCE_COLOR
      // warning embeds a PID, so do not require byte-identical combined streams.
      expect(viaOut.length, `${spec.file} symlink spawn produced no output`).toBeGreaterThan(0);
      expect(viaOut).toContain(spec.distinctive);
      expect(directOut).toContain(spec.distinctive);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  it.skipIf(!canSymlinkRepo()).each(CLI_1515)(
    "symlinked-parent invocation of $file prints its distinctive output",
    (spec) => {
      expectSymlinkedRunMatchesDirect(spec);
    },
    Math.max(...CLI_1515.map((spec) => spec.timeoutMs ?? 15_000))
  );
});

describe("Family D over-permissive path no longer runs main (#1515)", () => {
  it("a wrapper whose path contains neon-rehearsal-cow-guard does not run main", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "is-main-1515-d-"));
    try {
      const decoyDir = path.join(tmp, "neon-rehearsal-cow-guard-DRY-RUN");
      fs.mkdirSync(decoyDir);
      const wrapper = path.join(decoyDir, "other.mjs");
      const target = pathToFileURL(
        path.join(ROOT, "scripts", "neon-rehearsal-cow-guard.mjs")
      ).href;
      fs.writeFileSync(
        wrapper,
        `import ${JSON.stringify(target)};\nconsole.log("IMPORT_OK");\n`
      );
      expect(wrapper).toContain("neon-rehearsal-cow-guard");
      const result = spawnSync(process.execPath, [wrapper], {
        encoding: "utf8",
        timeout: 15_000,
        cwd: ROOT,
      });
      expect(result.stdout).toContain("IMPORT_OK");
      expect(combinedOutput(result)).not.toMatch(/usage: neon-rehearsal-cow-guard/);
      expect(result.stderr).not.toContain("::error::");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("isMainModule standing idiom assertion (#1515)", () => {
  function collectHits(predicate: (src: string) => boolean): string[] {
    const helper = path.resolve(ROOT, "scripts/lib/is-main.mjs");
    const hits: string[] = [];
    for (const file of listScriptFiles(path.join(ROOT, "scripts"), [".mjs", ".ts"])) {
      if (path.resolve(file) === helper) continue;
      if (file.includes(".test.")) continue;
      const src = fs.readFileSync(file, "utf8");
      if (predicate(src)) hits.push(path.relative(ROOT, file));
    }
    return hits;
  }

  it("scripts have zero Family B resolve(argv[1]) === fileURLToPath(import.meta.url) guards", () => {
    expect(collectHits((src) => FAMILY_B_RE.test(src))).toEqual([]);
  });

  it("scripts have zero Family C import.meta.url === file://${argv[1]} guards", () => {
    expect(collectHits((src) => FAMILY_C_RE.test(src))).toEqual([]);
  });

  it("scripts have zero Family D argv[1] endsWith/includes entry-point guards", () => {
    expect(collectHits((src) => FAMILY_D_RE.test(src))).toEqual([]);
  });
});
