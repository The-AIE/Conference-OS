#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * preflight — the ONE command a lane runs before opening or updating a PR.
 *
 * Runs the same gates CI enforces, fastest-failing first, so a cold-start
 * worker never discovers the gate layers one CI failure at a time (the
 * 2026-07-30 security batch took three review bounces exactly that way:
 * unit assertions, then the test-integrity sensor, then e2e URL patterns).
 *
 *   node scripts/preflight.mjs            # full local gate
 *   node scripts/preflight.mjs --fast     # skip the production build
 *
 * Exit code 0 = paste the output in your PR test plan. Anything else = fix
 * before pushing. This does NOT replace CI; it front-runs it.
 */
import { spawnSync } from "node:child_process";

const fast = process.argv.includes("--fast");
const results = [];

function run(name, cmd, args, opts = {}) {
  process.stdout.write(`\n=== ${name} ===\n`);
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  const ok = r.status === 0;
  results.push({ name, ok, skipped: false });
  return ok;
}

function baseSha() {
  const r = spawnSync("git", ["merge-base", "HEAD", "origin/main"], {
    encoding: "utf8",
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

let allOk = true;

// 1. Provider boundary — cheap architectural sensor for auth SDK coupling.
allOk =
  run("Clerk import boundary", "node", [
    "scripts/clerk-import-boundary.mjs",
  ]) && allOk;

// 2. Types — cheap signal, catches the widest class of worker mistakes.
allOk = run("Typecheck (tsc --noEmit)", "npx", ["tsc", "--noEmit"]) && allOk;

// 3. Lint — errors only (warnings are reported but non-blocking, same as CI).
allOk = run("Lint (npm run lint)", "npm", ["run", "lint"]) && allOk;

// 4. Full unit + spec suite — never a subset; subsets are how renamed or
//    time-dependent assertions slip through to CI.
allOk = run("Unit + spec tests (vitest run)", "npx", ["vitest", "run"]) && allOk;

// 5. Test-integrity sensor parity — the same disappeared-test scan CI runs.
//    A rename/removal needs "- Test-integrity: intentional #<issue>" in the
//    PR body; find out HERE, not from a red check. A guard/sensor change
//    needs "- Mutation-proof: ..." — a stated, reviewable claim that a
//    mutation proof exists, not a mutation proof (#1487).
const base = baseSha();
if (base) {
  allOk =
    run("Test-integrity sensor (vs merge-base)", "node", [
      "scripts/agent-test-integrity.mjs",
      "--base",
      base,
      "--head",
      "HEAD",
    ]) && allOk;
  allOk =
    run("Mutation-proof claim sensor (vs merge-base)", "node", [
      "scripts/agent-mutation-proof.mjs",
      "--base",
      base,
      "--head",
      "HEAD",
    ]) && allOk;
} else {
  results.push({ name: "Test-integrity sensor", ok: true, skipped: true });
  results.push({ name: "Mutation-proof claim sensor", ok: true, skipped: true });
  console.warn("! skipped test-integrity: no origin/main merge-base");
}

// 6. Production build — the slowest gate and the one that catches import
//    paths, server/client boundaries, and route-level breakage.
if (!fast) {
  allOk = run("Production build (npm run build)", "npm", ["run", "build"]) && allOk;
} else {
  results.push({ name: "Production build", ok: true, skipped: true });
}

console.log("\n=== preflight summary ===");
for (const r of results) {
  console.log(`${r.skipped ? "SKIP" : r.ok ? "PASS" : "FAIL"}  ${r.name}`);
}
console.log(`
Reminders CI will also enforce (not checkable here):
- PR body gate fields, exact strings: Active-work claim / "Isolation: dedicated worktree" (or "isolated hosted checkout") / Test-integrity / Mutation-proof
- DCO: commit author email must match the Signed-off-by trailer (use git commit -s)
- Changed runtime behavior? grep tests/e2e/ for assertions on the OLD behavior
- Schema files are additive-only and never edit an already-applied migration
`);
process.exit(allOk ? 0 : 1);
