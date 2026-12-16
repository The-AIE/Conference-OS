/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

function assertRelativePath(relativePath) {
  if (
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    path.isAbsolute(relativePath) ||
    relativePath.split("/").includes("..")
  ) {
    throw new Error(`invalid current-main split-surface path: ${JSON.stringify(relativePath)}`);
  }
}

function runGit(repoRoot, args, source) {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const detail = (result.stderr || result.error?.message || result.stdout || "no diagnostic").trim();
    throw new Error(`cannot read current-main split surface from ${source}: ${detail}`);
  }
  return result.stdout;
}

export function validateExportSurface(surface, source) {
  if (!surface || typeof surface !== "object" || Array.isArray(surface)) {
    throw new Error(`${source}: export surface must be an object`);
  }
  if ("sha" in surface && !/^[0-9a-f]{40}$/.test(surface.sha)) {
    throw new Error(`${source}: export surface sha must be 40 lowercase hex characters`);
  }
  if ("file" in surface && (typeof surface.file !== "string" || surface.file.length === 0)) {
    throw new Error(`${source}: export surface file must be a non-empty string`);
  }

  /** @type {{ all: string[], values: string[], types: string[] }} */
  const groups = { all: [], values: [], types: [] };
  for (const key of ["all", "values", "types"]) {
    const names = surface[key];
    if (!Array.isArray(names) || names.length === 0) {
      throw new Error(`${source}: export surface ${key} must be a non-empty array`);
    }
    if (names.some((name) => typeof name !== "string" || name.length === 0)) {
      throw new Error(`${source}: export surface ${key} contains an invalid name`);
    }
    if (new Set(names).size !== names.length) {
      throw new Error(`${source}: export surface ${key} contains a duplicate name`);
    }
    groups[key] = [...names];
  }

  const valueNames = new Set(groups.values);
  const typeNames = new Set(groups.types);
  const overlap = groups.values.filter((name) => typeNames.has(name));
  if (overlap.length > 0) {
    throw new Error(`${source}: export surface classifies ${overlap.join(", ")} as both value and type`);
  }
  const partition = new Set([...groups.values, ...groups.types]);
  const missing = groups.all.filter((name) => !partition.has(name));
  const extra = [...partition].filter((name) => !groups.all.includes(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `${source}: export surface partition drifted; unclassified [${missing.join(", ")}]; extra [${extra.join(", ")}]`,
    );
  }
  return groups;
}

export function readOriginMainFile(repoRoot, relativePath) {
  assertRelativePath(relativePath);
  const source = `git show origin/main:${relativePath}`;
  const text = runGit(repoRoot, ["show", `origin/main:${relativePath}`], source);
  if (text.length === 0) {
    throw new Error(`cannot read current-main split surface from ${source}: empty output`);
  }
  return { text, source };
}

export function loadAnchoredExportSurface(repoRoot, fixturePath) {
  assertRelativePath(fixturePath);
  const workingPath = path.join(repoRoot, fixturePath);
  const bytes = readFileSync(workingPath, "utf8");
  const origin = readOriginMainFile(repoRoot, fixturePath);
  if (bytes !== origin.text) {
    throw new Error(
      `${fixturePath} differs byte-for-byte from current origin/main; source: ${origin.source}`,
    );
  }
  let fixture;
  try {
    fixture = JSON.parse(bytes);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${fixturePath}: cannot parse anchored export surface: ${detail}`);
  }
  const surface = validateExportSurface(fixture, fixturePath);
  return { bytes, source: origin.source, surface };
}

export function readOriginMainMiddlewareSources(repoRoot) {
  const listSource = "git ls-tree -r --name-only origin/main -- src/lib/middleware";
  const listed = runGit(
    repoRoot,
    ["ls-tree", "-r", "--name-only", "origin/main", "--", "src/lib/middleware"],
    listSource,
  );
  const modules = listed
    .trim()
    .split("\n")
    .filter((name) => name.endsWith(".ts"));
  const names = ["src/middleware.ts", ...modules];
  if (new Set(names).size !== names.length) {
    throw new Error(`cannot read current-main split surface from ${listSource}: duplicate path`);
  }
  const files = names.map((name) => {
    const origin = readOriginMainFile(repoRoot, name);
    return { name, source: origin.text };
  });
  return {
    files,
    sources: [listSource, ...names.map((name) => `git show origin/main:${name}`)],
  };
}
