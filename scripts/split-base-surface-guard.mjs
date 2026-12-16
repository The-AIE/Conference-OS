/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importSpecifiers, publicSurface } from "./lib/split-surface.mjs";
import { isMainModule } from "./lib/is-main.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SURFACES = [
  { fixture: "tests/fixtures/split-base-surfaces/data-subject-rights.json", kind: "exports" },
  { fixture: "tests/fixtures/split-base-surfaces/install-updates.json", kind: "exports" },
  { fixture: "tests/fixtures/split-base-surfaces/middleware-imports.json", kind: "middleware" },
];

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function originMainFile(file) {
  if (typeof file !== "string" || file.startsWith("/") || file.includes("..")) throw new Error("invalid origin/main path");
  return git(["show", `origin/main:${file}`]);
}

function originMainMiddleware(readMain = originMainFile, listMain = () =>
  git(["ls-tree", "-r", "--name-only", "origin/main", "--", "src/lib/middleware"])) {
  const modules = listMain().trim().split("\n").filter((name) => name.endsWith(".ts"));
  const files = ["src/middleware.ts", ...modules];
  return [...new Set(files.flatMap((file) => importSpecifiers(file, readMain(file))))].sort();
}

export function exportSurface(file, source, diagnostics) {
  return publicSurface(file, source, diagnostics);
}
export { importSpecifiers };
export function originMainMiddlewareSpecifiers(readMain, listMain) {
  return originMainMiddleware(readMain, listMain);
}

export function verifySurface(surface, fixture, readMain = originMainFile, listMain) {
  if (!surface || !fixture || typeof fixture !== "object") throw new Error("cannot evaluate split surface");
  const trusted = surface.kind === "middleware"
    ? { ...fixture, specifiers: originMainMiddleware(readMain, listMain) }
    : JSON.parse(readMain(surface.fixture));
  if (JSON.stringify(fixture) !== JSON.stringify(trusted)) {
    throw new Error(`${surface.fixture} drifted from current origin/main`);
  }
}

export function verifySplitBaseSurfaces() {
  for (const surface of SURFACES) {
    const fixture = JSON.parse(readFileSync(path.join(ROOT, surface.fixture), "utf8"));
    verifySurface(surface, fixture);
  }
}

if (isMainModule(import.meta.url)) {
  verifySplitBaseSurfaces();
  console.log("Split-base surface guard passed.");
}
