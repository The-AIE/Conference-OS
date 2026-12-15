/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Run serially in a memory-limited scope. Every mutation restores its source in finally.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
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
const browser = ["tsx", "tests/browser/showcase-proof.ts", "--geometry-only"];
const mutations = [
  [
    "paging-stride",
    scroller,
    "stride || Infinity",
    "Infinity",
    ["tsx", "tests/browser/showcase-proof.ts"],
  ],
  [
    "empty",
    scroller,
    "if (items.length === 0) return null;",
    "if (false) return null;",
  ],
  ["keys", scroller, "isValidElement(child) ? child.key : index", "index"],
  [
    "pointer",
    scroller,
    "pointerFocus.current || event.target",
    "false || event.target",
  ],
  [
    "keyboard-focus",
    scroller,
    "event.target.scrollIntoView({",
    "if (false) event.target.scrollIntoView({",
  ],
  [
    "rtl-sign",
    scroller,
    "const sign = fromEnd || probe.scrollLeft === 0 ? -1 : 1;",
    "const sign = 1;",
  ],
  ["rtl-origin", scroller, "axis.current.fromEnd ? max : 0", "0"],
  ["start", scroller, "start: offset <= 1", "start: false"],
  ["end", scroller, "end: offset >= max - 1", "end: false"],
  [
    "arrow-direction",
    scroller,
    "page(forward ? 1 : -1);",
    "page(forward ? -1 : 1);",
  ],
  ["instant", scroller, 'reduced ? "instant" : "smooth"', '"smooth"'],
  ["control-height", scroller, "mt-2 flex h-11", "mt-2 flex h-0"],
  ["paint-padding", scroller, "p-6 scroll-p-6", "p-0 scroll-p-0"],
  ["snap", scroller, "snap-x snap-mandatory", "snap-none"],
  ["threshold", marquee, "usable.length >= 16", "usable.length >= 17"],
  [
    "usable",
    marquee,
    '(entry) => entry.kind === "company" || entry.imageUrl,',
    "() => true,",
  ],
  [
    "row-direction",
    css,
    "animation-direction: reverse;",
    "animation-direction: normal;",
    browser,
  ],
  [
    "loop-distance",
    css,
    "100% { transform: translateX(-50%); }",
    "100% { transform: translateX(-40%); }",
    browser,
  ],
  ["wide-copy", marquee, "min-w-[100vw]", "min-w-0"],
  [
    "equal-copies",
    marquee,
    "style={copyStyle}",
    "style={duplicate ? undefined : copyStyle}",
    browser,
  ],
  ["pause", marquee, "explicitlyPaused || hovering", "hovering"],
  [
    "duration",
    marquee,
    "speedSeconds ?? Math.max",
    "(speedSeconds ? speedSeconds / rowCount : undefined) ?? Math.max",
  ],
  ["person-failure", marquee, "!entry.imageUrl || errored", "!entry.imageUrl"],
  [
    "company-failure",
    marquee,
    "  if (entry.imageUrl && !errored && isVectorMark",
    "  if (errored) return null;\n  if (entry.imageUrl && !errored && isVectorMark",
  ],
  ["shared-failure", marquee, "failedImages.has(entry.imageUrl)", "false"],
  ["prehydration-failure", marquee, "image.complete", "false"],
  [
    "reduced-motion",
    marquee,
    "const reducedMotion = useReducedMotion();",
    "const reducedMotion = false;",
  ],
  [
    "broadside-name",
    speakers,
    'aria-label="Featured speakers"',
    'label="Featured speakers"',
  ],
  [
    "guide",
    "docs/user/event-setup-how-to.md",
    "Reduced motion makes paging instant.",
    "Reduced motion makes paging smooth.",
  ],
];
mkdirSync("output/726/mutations", { recursive: true });
const selected = process.argv
  .find((arg) => arg.startsWith("--only="))
  ?.split("=")[1];
for (const [name, file, before, after, command = unit] of mutations.filter(
  (item) => !selected || item[0] === selected,
)) {
  const original = readFileSync(file, "utf8");
  assert(original.includes(before), `${name}: mutation target missing`);
  try {
    writeFileSync(file, original.replace(before, after));
    const result = spawnSync("npx", command, {
      encoding: "utf8",
      timeout: 120_000,
    });
    writeFileSync(
      `output/726/mutations/${name}.log`,
      `${result.stdout ?? ""}${result.stderr ?? ""}`,
    );
    assert(!result.error, `${name}: executor error`);
    assert.equal(result.status, 1, `${name}: mutation must fail an assertion`);
    assert.match(
      `${result.stdout}${result.stderr}`,
      /AssertionError|expected|toBe|toHave/i,
      `${name}: must be an assertion failure`,
    );
    console.log(`KILLED ${name}`);
  } finally {
    writeFileSync(file, original);
  }
}
