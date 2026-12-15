/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Run serially in a memory-limited scope against a disposable checkout copy.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const scroller = "src/components/showcase-scroller.tsx";
const marquee = "src/components/company-marquee.tsx";
const css = "src/app/globals.css";
const speakers =
  "src/app/(public)/events/[eventSlug]/components/landing-sections/speakers.tsx";
const unit = [
  "vitest",
  "run",
  "--maxWorkers=2",
  "tests/unit/showcase-scroller.test.ts",
  "tests/unit/company-marquee-motion.test.ts",
  "tests/unit/featured-speaker-scroller.test.ts",
  "tests/unit/showcase-guide.test.ts",
];
export const mutations = [
  ["paging-stride", scroller, "stride || Infinity", "Infinity", ["tsx","tests/browser/showcase-proof.ts"]],
  ["empty", scroller, "if (items.length === 0) return null;", "if (false) return null;"],
  ["keys", scroller, "isValidElement(child) ? child.key : index", "index"],
  ["pointer", scroller, "pointerFocus.current || event.target", "false || event.target"],
  ["click-delivery", scroller,
    "onScroll={sync}", "onScroll={sync}\n        onClickCapture={(event) => event.stopPropagation()}", ["tsx","tests/browser/showcase-proof.ts"]],
  ["keyboard-focus", scroller, "event.target.scrollIntoView({", "if (false) event.target.scrollIntoView({"],
  ["rtl-sign", scroller, "const sign = fromEnd || probe.scrollLeft === 0 ? -1 : 1;", "const sign = 1;"],
  ["rtl-origin", scroller, "axis.current.fromEnd ? max : 0", "0"],
  ["start", scroller, "start: offset <= 1", "start: false"],
  ["end", scroller, "end: offset >= max - 1", "end: false"],
  ["arrow-direction", scroller, "page(forward ? 1 : -1);", "page(forward ? -1 : 1);"],
  ["instant", scroller, "reduced ? \"instant\" : \"smooth\"", "\"smooth\""],
  ["control-height", scroller, "mt-2 flex h-11", "mt-2 flex h-0"],
  ["paint-padding", scroller, "p-6 scroll-p-6", "p-0 scroll-p-0"],
  ["snap", scroller, "snap-x snap-mandatory", "snap-none"],
  ["threshold", marquee, "usable.length >= 16", "usable.length >= 17"],
  ["usable", marquee, "(entry) => entry.kind === 'company' || entry.imageUrl,", "() => true,"],
  ["row-direction", css,
    "animation-direction: reverse;", "animation-direction: normal;", ["tsx","tests/browser/showcase-proof.ts","--geometry-only"]],
  ["loop-distance", css,
    "100% { transform: translateX(-50%); }", "100% { transform: translateX(-40%); }", ["tsx","tests/browser/showcase-proof.ts","--geometry-only"]],
  ["wide-copy", marquee, "min-w-[100vw]", "min-w-0"],
  ["equal-copies", marquee,
    "style={copyStyle}", "style={duplicate ? undefined : copyStyle}", ["tsx","tests/browser/showcase-proof.ts","--geometry-only"]],
  ["pause", marquee, "explicitlyPaused || hovering", "hovering"],
  ["duration", marquee, "const duration = speedSeconds ?? 220;", "const duration = speedSeconds ? speedSeconds / rowCount : 220;"],
  ["person-failure", marquee, "!entry.imageUrl || errored", "!entry.imageUrl"],
  ["company-failure", marquee,
    "  if (entry.imageUrl && !errored && isVectorMark", "  if (errored) return null;\n  if (entry.imageUrl && !errored && isVectorMark"],
  ["shared-failure", marquee, "failures.has(entry.imageUrl)", "false"],
  ["prehydration-failure", marquee, "image.complete", "false"],
  ["reduced-motion", marquee, "const reducedMotion = useReducedMotion();", "const reducedMotion = false;"],
  ["broadside-name", speakers, "aria-label=\"Featured speakers\"", "label=\"Featured speakers\""],
  ["guide", "docs/user/event-setup-how-to.md", "Reduced motion makes paging instant.", "Reduced motion makes paging smooth."],
  ["reduced-count", "tests/browser/showcase-proof.ts",
    ").toHaveCount(count);", ").toHaveCount(17);", ["tsx","tests/browser/showcase-proof.ts","--count=16"]],
  ["edge-focus", scroller, "aria-disabled={direction", "disabled={direction"],
  ["edge-activation", scroller, "if (max <= 1 || (direction === -1 ? offset <= 1 : offset >= max - 1)) return;", "if (false) return;"],
  ["probe-geometry", scroller, "width:1px;height:1px", "width:1px"],
  ["indicator-semantics", scroller, "data-scroll-position\n          aria-hidden=\"true\"", "data-scroll-position role=\"progressbar\""],
  ["fallback-containment", marquee, "min-h-9 w-28", "h-9 w-28", ["tsx","tests/browser/showcase-proof.ts"]],
  ["motion-speed", marquee, "distance / 8", "distance / (rowCount * 8)", ["tsx","tests/browser/showcase-proof.ts","--geometry-only"]],
  ["edge-fade", marquee, "maskImage: 'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)', WebkitMaskImage: 'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)'", "maskImage: 'none', WebkitMaskImage: 'none'"],
  ["memoized-copies", marquee, "memo(function MarqueeItems", "(function MarqueeItems"],
  ["memoized-rows", marquee, "[usable, rowCount]);", "[usable, rowCount, hovering]);"],
  ["resize-observation", scroller, "if (!observer) window.addEventListener", "window.addEventListener"],
  ["motion-subscription", "src/lib/hooks/use-reduced-motion.ts", "if (!listeners.size) query?.addEventListener", "query?.addEventListener"],
  ["motion-cleanup", "src/lib/hooks/use-reduced-motion.ts", "query?.removeEventListener(\"change\", notify);", "// missing cleanup"],
];
const INFRASTRUCTURE_FAILURE =
  /SyntaxError|Unexpected token|Transform failed|Build failed|ERR_MODULE_NOT_FOUND|Cannot find module|Failed to launch|Executable doesn't exist|browserType\.launch|Test timed out|TimeoutError/i;
const textOf = (result) => `${result.stdout ?? ""}${result.stderr ?? ""}`;

export function selectMutations(allMutations, selected) {
  if (!selected) return allMutations;
  const chosen = allMutations.filter(([name]) => name === selected);
  if (!chosen.length)
    throw new Error(
      `Invalid mutation selection "${selected}". Expected one of: ${allMutations.map(([name]) => name).join(", ")}`,
    );
  return chosen;
}

export function isExpectedAssertionFailure(command, result) {
  if (result.error || result.status !== 1) return false;
  const output = textOf(result);
  if (INFRASTRUCTURE_FAILURE.test(output)) return false;
  const testFiles = command.filter((argument) => argument.startsWith("tests/"));
  if (!testFiles.some((file) => output.includes(file))) return false;
  if (command[0] === "vitest")
    return /AssertionError:\s*expected\b/i.test(output) || /TestingLibraryElementError:/.test(output);
  if (command[0] === "tsx")
    return /AssertionError \[ERR_ASSERTION\]:/.test(output) ||
      /ExpectError: expect\([^\n]*\)\.(?:not\.)?to(?:Be|Equal|Have)/.test(output);
  return false;
}

function copyCheckout(repoRoot) {
  const sandboxRoot = mkdtempSync(path.join(tmpdir(), "conference-os-showcase-mutations-"));
  cpSync(repoRoot, sandboxRoot, {
    recursive: true,
    filter(source) {
      const [topLevel] = path.relative(repoRoot, source).split(path.sep);
      return ![".git", ".next", "node_modules", "output", ".env", ".env.local"].includes(topLevel);
    },
  });
  symlinkSync(path.join(repoRoot, "node_modules"), path.join(sandboxRoot, "node_modules"), "dir");
  return sandboxRoot;
}

function executeCommand(command, cwd, signal) {
  return new Promise((resolve) => {
    const child = spawn(path.join(cwd, "node_modules", ".bin", command[0]), command.slice(1), {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const stop = () => child.kill("SIGTERM");
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, 120_000);
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => resolve({ status: null, stdout, stderr, error }));
    child.on("close", (status, childSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      const error = timedOut
        ? new Error("Timed out after 120000ms")
        : signal?.aborted
          ? new Error("Mutation run cancelled")
          : childSignal ? new Error(`Child exited on ${childSignal}`) : undefined;
      resolve({
        status, stdout, stderr, error,
      });
    });
  });
}

export async function runMutations({
  allMutations = mutations,
  selected,
  repoRoot = process.cwd(),
  outputRoot = path.join(repoRoot, "output", "726", "mutations"),
  signal,
  runCommand = executeCommand,
  onSandbox = () => {},
} = {}) {
  const chosen = selectMutations(allMutations, selected);
  mkdirSync(outputRoot, { recursive: true });
  const sandboxRoot = copyCheckout(repoRoot);
  onSandbox(sandboxRoot);
  try {
    const commands = new Map(chosen.map((mutation) => {
      const command = mutation[4] ?? unit;
      return [JSON.stringify(command), command];
    }));
    let baselineIndex = 0;
    for (const command of commands.values()) {
      if (signal?.aborted) throw new Error("Mutation run cancelled");
      const result = await runCommand(command, sandboxRoot, signal);
      writeFileSync(path.join(outputRoot, `baseline-${baselineIndex++}.log`), textOf(result));
      if (result.error || result.status !== 0)
        throw new Error(
          `BASELINE FAILURE (${command.join(" ")}): ${result.error?.message ?? `exit ${result.status}`}`,
        );
      console.log(`BASELINE PASS ${command.join(" ")}`);
    }

    for (const [name, file, before, after, command = unit] of chosen) {
      if (signal?.aborted) throw new Error("Mutation run cancelled");
      const sandboxFile = path.join(sandboxRoot, file);
      const original = readFileSync(sandboxFile, "utf8");
      assert(original.includes(before), `${name}: mutation target missing`);
      writeFileSync(sandboxFile, original.replace(before, after));
      try {
        const result = await runCommand(command, sandboxRoot, signal);
        writeFileSync(path.join(outputRoot, `${name}.log`), textOf(result));
        assert(!result.error, `${name}: executor error: ${result.error?.message}`);
        assert.equal(result.status, 1, `${name}: mutation must fail an assertion`);
        assert(isExpectedAssertionFailure(command, result),
          `${name}: failure was not the expected ${command[0]} assertion signal`,
        );
        console.log(`KILLED ${name}`);
      } finally {
        writeFileSync(sandboxFile, original);
      }
    }
  } finally {
    assert(sandboxRoot.startsWith(path.join(tmpdir(), "conference-os-showcase-mutations-")),
      "refusing to remove an unexpected mutation sandbox",
    );
    rmSync(sandboxRoot, { recursive: true, force: true });
  }
}

async function selfTest() {
  const entries = [["first"], ["second"]];
  assert.equal(selectMutations(entries), entries);
  assert.deepEqual(selectMutations(entries, "second"), [["second"]]);
  assert.throws(() => selectMutations(entries, "missing"), /Invalid mutation selection/);
  const invalid = spawnSync(process.execPath, [process.argv[1], "--only=missing"], { encoding: "utf8" });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid mutation selection "missing"/);
  const failed = (stderr) => ({ status: 1, stdout: "", stderr });
  assert(isExpectedAssertionFailure(["vitest", "tests/unit/fixture.ts"], failed("tests/unit/fixture.ts AssertionError: expected 1 to be 2")));
  assert(isExpectedAssertionFailure(["tsx", "tests/browser/fixture.ts"], failed("tests/browser/fixture.ts ExpectError: expect(locator).toHaveAttribute(expected) failed")));
  assert(!isExpectedAssertionFailure(["tsx", "tests/browser/fixture.ts"], failed("tests/browser/fixture.ts SyntaxError: Unexpected token '<' expected assertion")));
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), "showcase-runner-test-"));
  const fixtureFile = path.join(fixtureRoot, "fixture.ts");
  const outputRoot = path.join(fixtureRoot, "receipts");
  writeFileSync(fixtureFile, "alpha beta\n");
  const fixtures = [
    ["alpha", "fixture.ts", "alpha", "changed-alpha", ["tsx", "tests/fixture.ts"]],
    ["beta", "fixture.ts", "beta", "changed-beta", ["tsx", "tests/fixture.ts"]],
  ];
  try {
    const calls = [];
    await runMutations({
      repoRoot: fixtureRoot,
      outputRoot,
      allMutations: fixtures,
      runCommand: async (_command, cwd) => {
        const value = readFileSync(path.join(cwd, "fixture.ts"), "utf8");
        calls.push(value);
        return value === "alpha beta\n" ? { status: 0, stdout: "", stderr: "" }
          : failed("tests/fixture.ts AssertionError [ERR_ASSERTION]: fixture");
      },
    });
    assert.equal(calls.length, 3, "one baseline plus two mutations");
    let baselineCalls = 0;
    await assert.rejects(runMutations({
      repoRoot: fixtureRoot,
      outputRoot,
      allMutations: fixtures,
      runCommand: async () => ({ status: ++baselineCalls === 1 ? 2 : 1, stdout: "", stderr: "startup failure" }),
    }), /BASELINE FAILURE/);
    assert.equal(baselineCalls, 1, "a failed baseline prevents mutations");
    const controller = new AbortController();
    let sandbox;
    let cancellationCalls = 0;
    await assert.rejects(runMutations({
      repoRoot: fixtureRoot,
      outputRoot,
      signal: controller.signal,
      onSandbox: (value) => (sandbox = value),
      allMutations: fixtures.slice(0, 1),
      runCommand: async () => {
        if (++cancellationCalls === 1) return { status: 0, stdout: "", stderr: "" };
        controller.abort();
        return { status: null, stdout: "", stderr: "", error: new Error("cancelled") };
      },
    }), /executor error: cancelled/);
    assert.equal(readFileSync(fixtureFile, "utf8"), "alpha beta\n");
    assert.equal(existsSync(sandbox), false);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
  console.log("PASS mutation runner self-test");
}

async function main() {
  const selected = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    if (process.argv.includes("--self-test")) await selfTest();
    else await runMutations({ selected, signal: controller.signal });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = controller.signal.aborted ? 130 : 1;
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main();
}
