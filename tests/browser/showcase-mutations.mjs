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
const speakers = "src/app/(public)/events/[eventSlug]/components/landing-sections/speakers.tsx";
const browser = ["tsx", "tests/browser/showcase-proof.ts"], geometry = [...browser, "--geometry-only"];
const unit = ["vitest", "run", "--maxWorkers=2", "tests/unit/showcase-scroller.test.ts",
  "tests/unit/company-marquee-motion.test.ts", "tests/unit/featured-speaker-scroller.test.ts", "tests/unit/showcase-guide.test.ts"];
export const mutations = [
  ["touch-focus", scroller, "onClickCapture={() => { pointerFocus.current = false; }}", "onPointerUpCapture={() => { pointerFocus.current = false; }}"],
  ["svg-intrinsic", marquee, "void image.decode?.().catch(() => onFailure(entry.imageUrl!));", "onFailure(entry.imageUrl);"],
  ["touch-hover", marquee, 'onPointerEnter={(event) => { setHovering(event.pointerType === "mouse"); }}', 'onMouseEnter={() => setHovering(true)}'],
  ["control-footprint", marquee, 'absolute inset-y-0 end-1 flex items-center', 'flex h-14 items-center justify-end px-1'],
  ["failure-listeners", marquee, "emptyListeners.forEach", "listeners.get(null)?.forEach"],
  ["live-direction", scroller, '(getComputedStyle(element).direction === "rtl") !== axis.current.rtl', 'false', browser],
  ["duration-continuity", marquee, "if (animation) animation.currentTime = ((phase % 1 + 1) % 1) * seconds * 1000;", "if (animation) void phase;", geometry],
  ["scroller-target-size", scroller, 'type="button"', 'type="button" style={{width:43,height:43,minWidth:0,minHeight:0}}', geometry],
  ["marquee-target-size", marquee, 'type="button"', 'type="button" style={{width:43,height:43,minWidth:0,minHeight:0}}', geometry],
  ["hero-motion", "src/components/hero-background-media.tsx", "return useReducedMotion(true);", "return false;"],
  ["ribbon-motion", "src/components/homepage/track-record-ribbon.tsx", "if (reduced) return;", "if (false) return;"],
  ["map-motion", "src/components/homepage/place-triangle-map.tsx", "if (reduced) return;", "if (false) return;"],
  ["testimonial-motion", "src/components/homepage/testimonial-video.tsx", "reduced && !previous.current", "false"],
  ["paging-stride", scroller, "stride || Infinity", "Infinity", browser],
  ["empty", scroller, "if (items.length === 0) return null;", "if (false) return null;"],
  ["keys", scroller, "isValidElement(child) ? child.key : index", "index"],
  ["pointer", scroller, "pointerFocus.current || event.target", "false || event.target"],
  ["click-delivery", scroller, "onClickCapture={() => { pointerFocus.current = false; }}", "onClickCapture={(event) => { pointerFocus.current = false; event.stopPropagation(); }}", browser],
  ["click-scroll", scroller, "onScroll={sync}", "onScroll={sync}\n        onClick={() => { track.current!.scrollLeft += getComputedStyle(track.current!).direction === 'rtl' ? -200 : 200; }}", browser],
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
  ["row-direction", css, "animation-direction: reverse;", "animation-direction: normal;", geometry],
  ["loop-distance", css, "100% { transform: translateX(-50%); }", "100% { transform: translateX(-40%); }", geometry],
  ["wide-copy", marquee, "min-w-[100vw]", "min-w-0"],
  ["equal-copies", marquee, "style={copyStyle}", "style={duplicate ? undefined : copyStyle}", geometry],
  ["row-loop-width", marquee, "style={copyStyle}", "style={index ? { ...copyStyle, width: `calc(${copyStyle.width} + .2px)` } : copyStyle}", geometry],
  ["pause", marquee, "explicitlyPaused || hovering", "hovering"],
  ["duration", marquee, "const duration = speedSeconds ?? 220;", "const duration = speedSeconds ? speedSeconds / rowCount : 220;"],
  ["person-failure", marquee, "!entry.imageUrl || errored", "!entry.imageUrl"],
  ["company-failure", marquee, "  if (entry.imageUrl && !errored && isVectorMark", "  if (errored) return null;\n  if (entry.imageUrl && !errored && isVectorMark"],
  ["shared-failure", marquee, "failures.has(entry.imageUrl)", "false"],
  ["prehydration-failure", marquee, "image.complete", "false"],
  ["reduced-motion", marquee, "const reducedMotion = useReducedMotion();", "const reducedMotion = false;"],
  ["broadside-name", speakers, 'aria-label="Featured speakers"', 'label="Featured speakers"'],
  ["guide", "docs/user/event-setup-how-to.md", "| Reduced-motion paging | instant |", "| Reduced-motion paging | smooth |"],
  ["reduced-count", "tests/browser/showcase-proof.ts", ").toHaveCount(count);", ").toHaveCount(17);", ["tsx","tests/browser/showcase-proof.ts","--count=16"]],
  ["edge-focus", scroller, "aria-disabled={direction", "disabled={direction"],
  ["edge-activation", scroller, "if (max <= 1 || (direction === -1 ? offset <= 1 : offset >= max - 1)) return;", "if (false) return;"],
  ["probe-geometry", scroller, "width:1px;height:1px", "width:1px"],
  ["indicator-semantics", scroller, "data-scroll-position\n          aria-hidden=\"true\"", "data-scroll-position role=\"progressbar\""],
  ["fallback-containment", marquee, "min-h-9 w-28", "h-9 w-28", browser],
  ["motion-speed", marquee, "distance / 8", "distance / (rowCount * 8)", geometry],
  ["edge-fade", marquee, "maskImage: 'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)', WebkitMaskImage: 'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)'", "maskImage: 'none', WebkitMaskImage: 'none'"],
  ["memoized-copies", marquee, "memo(function MarqueeItems", "(function MarqueeItems"],
  ["memoized-rows", marquee, "[usable, rowCount]);", "[usable, rowCount, hovering]);"],
  ["resize-observation", scroller, "if (!observer) window.addEventListener", "window.addEventListener"],
  ["motion-subscription", "src/lib/hooks/use-reduced-motion.ts", "if (!listeners.size) {", "{"],
  ["motion-cleanup", "src/lib/hooks/use-reduced-motion.ts", "query.removeEventListener(\"change\", notify);", "void 0;"],
];
const INFRASTRUCTURE_FAILURE = /SyntaxError|Unexpected token|Transform failed|Build failed|ERR_MODULE_NOT_FOUND|Cannot find module|Failed to launch|Executable doesn't exist|browserType\.launch|Test timed out|TimeoutError/i;
const textOf = (result) => `${result.stdout ?? ""}${result.stderr ?? ""}`;

export function selectMutations(allMutations, selected) {
  if (!selected) return allMutations;
  const chosen = allMutations.filter(([name]) => name === selected);
  if (!chosen.length) throw new Error(`Invalid mutation selection "${selected}". Expected one of: ${allMutations.map(([name]) => name).join(", ")}`);
  return chosen;
}

export function isExpectedAssertionFailure(command, result) {
  if (result.error || result.status !== 1) return false;
  const output = textOf(result);
  if (INFRASTRUCTURE_FAILURE.test(output)) return false;
  const testFiles = command.filter((argument) => argument.startsWith("tests/"));
  if (!testFiles.some((file) => output.includes(file))) return false;
  if (command[0] === "vitest") return /AssertionError:\s*expected\b/i.test(output) || /TestingLibraryElementError:/.test(output);
  if (command[0] === "tsx") return /AssertionError \[ERR_ASSERTION\]:/.test(output) || /ExpectError: expect\([^\n]*\)\.(?:not\.)?to(?:Be|Equal|Have)/.test(output);
  return false;
}

function copyCheckout(repoRoot, sandboxRoot) {
  cpSync(repoRoot, sandboxRoot, {
    recursive: true,
    filter(source) {
      const [topLevel] = path.relative(repoRoot, source).split(path.sep);
      return ![".git", ".next", "node_modules", "output", ".env", ".env.local"].includes(topLevel);
    }, });
  symlinkSync(path.join(repoRoot, "node_modules"), path.join(sandboxRoot, "node_modules"), "dir");
}

function groupMembers(group) {
  if (process.platform === "win32") return [];
  const listed = spawnSync("ps", ["-eo", "pid=,pgid="], { encoding: "utf8" });
  if (listed.status !== 0) return [];
  return listed.stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
    .filter(([, pgid]) => pgid === group).map(([pid]) => pid).sort((pid) => pid === group ? 1 : -1);
}

function signalGroup(group, child, signal) {
  const members = groupMembers(group);
  if (!members.length) { child.kill(signal); return; }
  for (const pid of members) try { process.kill(pid, signal); } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function executeCommand(command, cwd, signal, { timeoutMs = 120_000, graceMs = 1_000, forceMs = 1_000 } = {}) {
  return new Promise((resolve) => {
    const executable = path.isAbsolute(command[0]) ? command[0] : path.join(cwd, "node_modules", ".bin", command[0]);
    const child = spawn(executable, command.slice(1), {
      cwd, env: process.env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "", settled = false, shutdownError, graceTimer, forceTimer;
    const out = (chunk) => (stdout += chunk), err = (chunk) => (stderr += chunk);
    const finish = (status, childSignal, error = shutdownError) => {
      if (settled) return; settled = true;
      clearTimeout(timer); clearTimeout(graceTimer); clearTimeout(forceTimer);
      signal?.removeEventListener("abort", abort); child.removeAllListeners("error"); child.removeAllListeners("close");
      child.stdout?.removeListener("data", out); child.stderr?.removeListener("data", err);
      resolve({ status, stdout, stderr, error: error ?? (childSignal ? new Error(`Child exited on ${childSignal}`) : undefined) });
    };
    const stop = (error) => {
      if (shutdownError) return; shutdownError = error;
      signalGroup(child.pid, child, "SIGTERM");
      graceTimer = setTimeout(() => signalGroup(child.pid, child, "SIGKILL"), graceMs);
      forceTimer = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); finish(null, "SIGKILL"); }, graceMs + forceMs);
    };
    const abort = () => stop(new Error("Mutation run cancelled"));
    const timer = setTimeout(() => stop(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", out); child.stderr.on("data", err);
    child.on("error", (error) => finish(null, null, error));
    child.on("close", (status, childSignal) => finish(status, childSignal));
    if (signal?.aborted) abort();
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
  const sandboxRoot = mkdtempSync(path.join(tmpdir(), "conference-os-showcase-mutations-"));
  try {
    copyCheckout(repoRoot, sandboxRoot);
    onSandbox(sandboxRoot);
    const commands = new Map(chosen.map((mutation) => { const command = mutation[4] ?? unit; return [JSON.stringify(command), command]; }));
    let baselineIndex = 0;
    for (const command of commands.values()) {
      if (signal?.aborted) throw new Error("Mutation run cancelled");
      const result = await runCommand(command, sandboxRoot, signal);
      writeFileSync(path.join(outputRoot, `baseline-${baselineIndex++}.log`), textOf(result));
      if (result.error || result.status !== 0) throw new Error(`BASELINE FAILURE (${command.join(" ")}): ${result.error?.message ?? `exit ${result.status}`}`);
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
        assert(isExpectedAssertionFailure(command, result), `${name}: failure was not the expected ${command[0]} assertion signal`);
        console.log(`KILLED ${name}`);
      } finally {
        writeFileSync(sandboxFile, original);
      }
    }
  } finally {
    assert(sandboxRoot.startsWith(path.join(tmpdir(), "conference-os-showcase-mutations-")), "refusing to remove an unexpected mutation sandbox");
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
    let setupSandbox;
    let setupCalls = 0;
    await assert.rejects(runMutations({
      repoRoot: fixtureRoot, outputRoot, allMutations: fixtures,
      onSandbox: (value) => { setupSandbox = value; throw new Error("setup hook failed"); },
      runCommand: async () => { setupCalls++; return { status: 0, stdout: "", stderr: "" }; },
    }), /setup hook failed/);
    assert.equal(setupCalls, 0, "setup failure must precede mutation execution");
    assert.equal(existsSync(setupSandbox), false, "setup failure must remove its partial sandbox");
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
    const waitFor = async (file) => {
      for (let tries = 0; tries < 100 && !existsSync(file); tries++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert(existsSync(file), `process did not create ${file}`);
    };
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const processCase = async (name, source) => {
      const script = path.join(fixtureRoot, `${name}.mjs`), ready = `${script}.ready`;
      writeFileSync(script, source.replaceAll("READY", JSON.stringify(ready)));
      const abort = new AbortController(), started = Date.now();
      const pending = executeCommand([process.execPath, script], process.cwd(), abort.signal, { timeoutMs: 5_000, graceMs: 100, forceMs: 100 });
      await waitFor(ready); abort.abort();
      return { result: await pending, elapsed: Date.now() - started, pids: readFileSync(ready, "utf8").trim().split(" ").map(Number) };
    };
    const responsive = await processCase("responsive", `import{writeFileSync}from"node:fs";writeFileSync(READY,String(process.pid));process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1e3)`);
    assert.match(responsive.result.error.message, /cancelled/); assert(responsive.elapsed < 1_000); assert(responsive.pids.every((pid) => !alive(pid)));
    const ignoring = await processCase("ignoring", `import{writeFileSync}from"node:fs";writeFileSync(READY,String(process.pid));process.on("SIGTERM",()=>{});setInterval(()=>{},1e3)`);
    assert.match(ignoring.result.error.message, /cancelled/); assert(ignoring.elapsed < 1_000); assert(ignoring.pids.every((pid) => !alive(pid)));
    const descendant = await processCase("descendant", `import{spawn}from"node:child_process";import{writeFileSync}from"node:fs";let c=spawn(process.execPath,["-e","process.on('SIGTERM',()=>{});setInterval(()=>{},1e3)"],{stdio:["ignore","inherit","inherit"]});writeFileSync(READY,process.pid+" "+c.pid);process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1e3)`);
    assert.match(descendant.result.error.message, /cancelled/); assert(descendant.elapsed < 1_000); assert(descendant.pids.every((pid) => !alive(pid)));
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
