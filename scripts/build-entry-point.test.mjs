/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "../tests/fixtures/operator-identifiers.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const buildPath = path.join(scriptsDir, "build.mjs");
const env = { ...process.env, VERCEL: "0" };

function run(args) {
  return spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 10_000 });
}

for (const mode of ["file symlink", "directory symlink", "preserved directory symlink"]) {
  test(`build executes its guard through a ${mode}`, (t) => {
    const dir = mkdtempSync(path.join(scriptsDir, ".build-entry-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const link = path.join(dir, mode === "file symlink" ? "entry.mjs" : "scripts");
    symlinkSync(mode === "file symlink" ? buildPath : scriptsDir, link);
    const entry = mode === "file symlink" ? link : path.join(link, "build.mjs");
    const result = run([...(mode.startsWith("preserved") ? ["--preserve-symlinks-main"] : []), entry]);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /only inside a recognized Vercel build/);
  });
}

for (const failure of ["unreadable", "mismatched"]) {
  test(`a direct build fails closed with an ${failure} entry path`, () => {
    // Simulate a path changing after Node has loaded the entry module. Other
    // module loading retains the real filesystem; only the realpath guard fails.
    const preload = `import fs from 'node:fs';
      const original = fs.realpathSync;
      let reads = 0;
      fs.realpathSync = (...args) => {
        const stack = new Error().stack;
        if (
          stack.includes('at getMainModuleStatus (') ||
          stack.includes('at isMainModule (')
        ) {
          ${failure === "unreadable"
            ? "throw Object.assign(new Error('entry disappeared'), { code: 'ENOENT' });"
            : "return original(...args) + (++reads);"}
        }
        return original(...args);
      };`;
    const result = run(["--import", `data:text/javascript,${encodeURIComponent(preload)}`, buildPath]);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unable to verify the build script entry point/);
  });
}

test("a direct build fails closed when import.meta.main is unavailable", (t) => {
  const dir = mkdtempSync(path.join(scriptsDir, ".build-entry-old-node-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = path.join(dir, "build.mjs");
  const source = readFileSync(buildPath, "utf8")
    .replaceAll('from "./', 'from "../')
    .replaceAll("import.meta.main", "undefined");
  writeFileSync(entry, source);

  const preload = `import fs from 'node:fs';
    const original = fs.realpathSync;
    fs.realpathSync = (...args) => {
      const stack = new Error().stack;
      if (
        stack.includes('at getMainModuleStatus (') ||
        stack.includes('at isMainModule (')
      ) {
        throw Object.assign(new Error('entry disappeared'), { code: 'ENOENT' });
      }
      return original(...args);
    };`;
  const result = run([
    "--import",
    `data:text/javascript,${encodeURIComponent(preload)}`,
    entry,
  ]);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unable to verify the build script entry point/);
});

test("importing the build runner does not start a build", () => {
  const result = run(["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(buildPath).href)});`]);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});
