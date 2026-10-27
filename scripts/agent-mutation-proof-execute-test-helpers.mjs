/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  EXECUTE_CLI_PATH,
  EXECUTE_LIB_PATH,
  parseVerdictOutput,
  spawnSyncProcessGroup,
} from "./agent-mutation-proof-execute-lib.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
export const REPO_ROOT = repoRoot;
export const EXECUTE_CLI = join(repoRoot, EXECUTE_CLI_PATH);
export const EXECUTE_LIB = join(repoRoot, EXECUTE_LIB_PATH);

const VITEST_CONFIG = `import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/spec/**/*.spec.ts"],
    environment: "node",
  },
});
`;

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

export function mutationProofBody(namedTestPath, why = "detect inverted boolean") {
  return `- Mutation-proof: ${why} -> ${namedTestPath} #1487\n`;
}

/**
 * @typedef {{
 *   baseFiles?: Record<string, string>,
 *   headFiles?: Record<string, string>,
 *   namedTestPath?: string,
 *   body?: string | null,
 *   linkNodeModules?: boolean,
 * }} MutationProofFixtureSpec
 *
 * @param {MutationProofFixtureSpec} [spec]
 */
export function createMutationProofFixture({
  baseFiles,
  headFiles,
  namedTestPath = "scripts/named.test.mjs",
  body,
  linkNodeModules = true,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mutation-proof-fx-"));
  git(dir, ["init"]);
  git(dir, ["config", "user.email", "mutation-proof@example.com"]);
  git(dir, ["config", "user.name", "Mutation Proof"]);
  git(dir, ["config", "commit.gpgsign", "false"]);

  writeTree(dir, baseFiles ?? { "README.md": "base\n" });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "base", "--allow-empty"]);
  const base = git(dir, ["rev-parse", "HEAD"]);

  writeTree(dir, headFiles);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "head", "--allow-empty"]);
  const head = git(dir, ["rev-parse", "HEAD"]);

  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`
  );
  writeFileSync(join(dir, "vitest.config.ts"), VITEST_CONFIG);
  if (linkNodeModules) {
    symlinkSync(join(repoRoot, "node_modules"), join(dir, "node_modules"));
  }

  const eventBody =
    body === null
      ? ""
      : (body ?? mutationProofBody(namedTestPath));
  const eventPath = join(dir, "github-event.json");
  writeFileSync(
    eventPath,
    `${JSON.stringify({
      pull_request: {
        number: 1,
        base: { sha: base },
        head: { sha: head },
        body: eventBody,
      },
      repository: { full_name: "The-AIE/conference-os" },
    })}\n`
  );

  return { dir, base, head, eventPath, namedTestPath };
}

export function removeMutationProofFixture(fixture) {
  if (fixture?.dir) rmSync(fixture.dir, { recursive: true, force: true });
}

export function fixtureArgv(fixture) {
  return [
    "--base",
    fixture.base,
    "--head",
    fixture.head,
    "--event",
    fixture.eventPath,
  ];
}

export function runExecuteCli(
  fixture,
  { cli = EXECUTE_CLI, env = {}, timeout = 60_000 } = {}
) {
  const result = spawnSyncProcessGroup(
    process.execPath,
    [cli, ...fixtureArgv(fixture)],
    {
      cwd: fixture.dir,
      encoding: "utf8",
      timeout,
      env: {
        ...process.env,
        MUTATION_PROOF_MUTANT_TIMEOUT_MS:
          env.MUTATION_PROOF_MUTANT_TIMEOUT_MS ?? "8000",
        ...env,
      },
    }
  );
  const parsed = parseVerdictOutput(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  return {
    status: result.status,
    signal: result.signal,
    error: result.error,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    verdict: parsed.verdict,
    reason: parsed.reason,
    mutants: parsed.mutants,
    truncated: parsed.truncated,
  };
}

export function readUnifiedDiff(fixture) {
  return execFileSync(
    "git",
    ["diff", "-U0", "-M", "--end-of-options", fixture.base, fixture.head],
    { cwd: fixture.dir, encoding: "utf8" }
  );
}

export function copyExecutor(transformLib = (source) => source, transformCli) {
  const cacheDir = join(repoRoot, "node_modules", ".cache");
  mkdirSync(cacheDir, { recursive: true });
  const dir = mkdtempSync(join(cacheDir, "mutation-proof-sabotage-"));
  const libDest = join(dir, "agent-mutation-proof-execute-lib.mjs");
  const cliDest = join(dir, "agent-mutation-proof-execute.mjs");
  writeFileSync(
    libDest,
    transformLib(readFileSync(EXECUTE_LIB, "utf8"))
  );
  const cliSource = readFileSync(EXECUTE_CLI, "utf8");
  writeFileSync(cliDest, transformCli ? transformCli(cliSource) : cliSource);
  copyFileSync(
    join(repoRoot, "scripts/agent-quality-sensors-lib.mjs"),
    join(dir, "agent-quality-sensors-lib.mjs")
  );
  const sharedLibDir = join(dir, "lib");
  mkdirSync(sharedLibDir, { recursive: true });
  copyFileSync(
    join(repoRoot, "scripts/lib/is-main.mjs"),
    join(sharedLibDir, "is-main.mjs")
  );
  return { dir, cli: cliDest, lib: libDest };
}

export function removeCopiedExecutor(copy) {
  rmSync(copy.dir, { recursive: true, force: true });
}

export function operatorFixtures() {
  return {
    boolean: {
      namedTestPath: "scripts/bool-guard.test.mjs",
      baseFiles: {
        "scripts/bool-guard.mjs": `export function isAllowed() {
  return false;
}
`,
        "scripts/bool-guard.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./bool-guard.mjs";
test("allows", () => {
  assert.equal(isAllowed(), true);
});
`,
      },
      headFiles: {
        "scripts/bool-guard.mjs": `export function isAllowed() {
  return true;
}
`,
        "scripts/bool-guard.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./bool-guard.mjs";
test("allows", () => {
  assert.equal(isAllowed(), true);
});
`,
      },
    },
    unwrap: {
      namedTestPath: "scripts/unwrap-guard.test.mjs",
      baseFiles: {
        "scripts/unwrap-guard.mjs": `function validate(input) {
  return { ok: true, value: input.value };
}
export function analyzeX(input) {
  return input;
}
`,
        "scripts/unwrap-guard.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { analyzeX } from "./unwrap-guard.mjs";
test("returns the validated object", () => {
  assert.deepEqual(analyzeX({ value: 1, extra: 2 }), { ok: true, value: 1 });
});
`,
      },
      headFiles: {
        "scripts/unwrap-guard.mjs": `function validate(input) {
  return { ok: true, value: input.value };
}
export function analyzeX(input) {
  return validate(input);
}
`,
        "scripts/unwrap-guard.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { analyzeX } from "./unwrap-guard.mjs";
test("returns the validated object", () => {
  assert.deepEqual(analyzeX({ value: 1, extra: 2 }), { ok: true, value: 1 });
});
`,
      },
    },
    throw: {
      namedTestPath: "scripts/throw-guard.test.mjs",
      baseFiles: {
        "scripts/throw-guard.mjs": `export function analyzeX(input) {
  if (!input?.ok) {
    void input;
  }
  return { ok: true, value: input.value };
}
`,
        "scripts/throw-guard.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { analyzeX } from "./throw-guard.mjs";
test("rejects missing ok", () => {
  assert.throws(() => analyzeX({}), /invalid/);
});
test("returns an object when ok", () => {
  assert.deepEqual(analyzeX({ ok: true, value: 1 }), { ok: true, value: 1 });
});
`,
      },
      headFiles: {
        "scripts/throw-guard.mjs": `export function analyzeX(input) {
  if (!input?.ok) {
    throw new Error("invalid");
  }
  return { ok: true, value: input.value };
}
`,
        "scripts/throw-guard.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { analyzeX } from "./throw-guard.mjs";
test("rejects missing ok", () => {
  assert.throws(() => analyzeX({}), /invalid/);
});
test("returns an object when ok", () => {
  assert.deepEqual(analyzeX({ ok: true, value: 1 }), { ok: true, value: 1 });
});
`,
      },
    },
    negate: {
      namedTestPath: "scripts/negate-guard.test.mjs",
      baseFiles: {
        "scripts/negate-guard.mjs": `export function isAllowed(ok) {
  if (!ok) {
    return 1;
  }
  return 0;
}
`,
        "scripts/negate-guard.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./negate-guard.mjs";
test("allows a true flag", () => {
  assert.equal(isAllowed(true), 1);
});
`,
      },
      headFiles: {
        "scripts/negate-guard.mjs": `export function isAllowed(ok) {
  if (ok) {
    return 1;
  }
  return 0;
}
`,
        "scripts/negate-guard.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { isAllowed } from "./negate-guard.mjs";
test("allows a true flag", () => {
  assert.equal(isAllowed(true), 1);
});
`,
      },
    },
  };
}

export const BOOLEAN_KILL = operatorFixtures().boolean;
