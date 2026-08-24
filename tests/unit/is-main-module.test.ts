/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sensors for #1514: symlink-safe isMainModule, adopted by the five
 * pathToFileURL(path.resolve(process.argv[1])) CLI guards and the two
 * ATA importers extracted from PR #1512.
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
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listMjsFiles(full));
    } else if (entry.name.endsWith(".mjs")) {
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
