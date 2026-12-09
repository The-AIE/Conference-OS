// Copyright (c) 2026 Mark R. Hinkle
// SPDX-License-Identifier: AGPL-3.0-or-later

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

type LockPackage = {
  cpu?: string[];
  dependencies?: Record<string, string>;
  dev?: boolean;
  devDependencies?: Record<string, string>;
  integrity?: string;
  libc?: string[];
  optional?: boolean;
  optionalDependencies?: Record<string, string>;
  os?: string[];
  resolved?: string;
  version?: string;
};

type PackageLock = { packages: Record<string, LockPackage> };
type PackageManifest = { devDependencies?: Record<string, string> };

const nodeRequire = createRequire(import.meta.url);
const { satisfies } = nodeRequire("semver") as {
  satisfies(version: string, range: string): boolean;
};
const manifestPath = fileURLToPath(new URL("../../package.json", import.meta.url));
const lockPath = fileURLToPath(new URL("../../package-lock.json", import.meta.url));
const testPath = fileURLToPath(new URL(import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PackageManifest;
const lock = JSON.parse(readFileSync(lockPath, "utf8")) as PackageLock;

function clone<T>(value: T): T {
  return structuredClone(value);
}

function requireMetadata(packages: PackageLock["packages"], path: string): LockPackage {
  const metadata = packages[path];
  if (!metadata) throw new Error(`missing locked package: ${path}`);
  return metadata;
}

function assertRegistryArtifact(path: string, metadata: LockPackage): void {
  if (!metadata.resolved?.startsWith("https://registry.npmjs.org/")) {
    throw new Error(`${path} must resolve from the npm registry`);
  }
  if (!metadata.integrity?.startsWith("sha512-")) {
    throw new Error(`${path} must have sha512 integrity`);
  }
}

function validateJsdomContract(
  candidateManifest: PackageManifest,
  candidateLock: PackageLock,
): void {
  const range = candidateManifest.devDependencies?.jsdom;
  if (!range) throw new Error("manifest must declare jsdom");

  const packages = candidateLock.packages;
  if (packages[""].devDependencies?.jsdom !== range) {
    throw new Error("lock root jsdom range must match the manifest");
  }

  const jsdom = requireMetadata(packages, "node_modules/jsdom");
  if (!jsdom.version || !satisfies(jsdom.version, range)) {
    throw new Error("locked jsdom version must satisfy the manifest range");
  }
  const expectedUrl = `https://registry.npmjs.org/jsdom/-/jsdom-${jsdom.version}.tgz`;
  if (jsdom.resolved !== expectedUrl) {
    throw new Error("locked jsdom registry artifact must match its selected version");
  }
  assertRegistryArtifact("node_modules/jsdom", jsdom);

  const jsdomPaths = Object.keys(packages).filter(
    (path) => path === "node_modules/jsdom" || path.endsWith("/node_modules/jsdom"),
  );
  if (jsdomPaths.length !== 1) throw new Error("lock must contain one root jsdom tree");
}

function packagePath(name: string): string {
  return `node_modules/${name}`;
}

function isRuntimeNativePackage(name: string): boolean {
  return (
    /^@img\/sharp-(?:libvips-)?/.test(name) ||
    /^@next\/(?:safe-image-optimization-|swc-)/.test(name)
  );
}

function expectedLinuxLibc(name: string): "glibc" | "musl" | undefined {
  if (!name.includes("linux")) return undefined;
  return name.includes("musl") ? "musl" : "glibc";
}

function expectedPlatform(name: string): string | undefined {
  return ["darwin", "freebsd", "linux", "win32"].find((platform) =>
    name.includes(`-${platform}`),
  );
}

function expectedCpu(name: string): string | undefined {
  return ["arm64", "x64", "ia32", "ppc64", "riscv64", "s390x", "arm"].find((cpu) =>
    new RegExp(`-${cpu}(?:-|$)`).test(name),
  );
}

function validateProductionNativeContract(candidateLock: PackageLock): void {
  const packages = candidateLock.packages;
  const root = requireMetadata(packages, "");
  if (!root.dependencies?.next) throw new Error("next must remain a production dependency");

  const pending = ["next"];
  const visited = new Set<string>();
  const nativeNames = new Set<string>();
  while (pending.length > 0) {
    const name = pending.pop()!;
    if (visited.has(name)) continue;
    visited.add(name);
    const metadata = requireMetadata(packages, packagePath(name));
    const dependencies = { ...metadata.dependencies, ...metadata.optionalDependencies };
    for (const dependencyName of Object.keys(dependencies)) {
      if (isRuntimeNativePackage(dependencyName)) nativeNames.add(dependencyName);
      if (dependencyName === "sharp" || dependencyName === "@next/safe-image-optimization") {
        pending.push(dependencyName);
      }
    }
  }

  if (!visited.has("sharp")) throw new Error("production next must reach sharp");
  if (!visited.has("@next/safe-image-optimization")) {
    throw new Error("production next must reach safe image optimization");
  }

  for (const name of nativeNames) {
    const path = packagePath(name);
    const metadata = requireMetadata(packages, path);
    if (metadata.optional !== true) throw new Error(`${path} must remain optional`);
    if (metadata.dev === true) throw new Error(`${path} must not be dev-only`);
    assertRegistryArtifact(path, metadata);

    const platform = expectedPlatform(name);
    if (platform && (metadata.os?.length !== 1 || metadata.os[0] !== platform)) {
      throw new Error(`${path} must select ${platform}`);
    }

    const cpu = expectedCpu(name);
    if (cpu && (metadata.cpu?.length !== 1 || metadata.cpu[0] !== cpu)) {
      throw new Error(`${path} must select ${cpu}`);
    }

    const libc = expectedLinuxLibc(name);
    if (libc && (metadata.libc?.length !== 1 || metadata.libc[0] !== libc)) {
      throw new Error(`${path} must select ${libc}`);
    }
  }
}

describe("package lock native runtime contract", () => {
  it("keeps the locked jsdom artifact aligned with its manifest range", () => {
    expect(() => validateJsdomContract(manifest, lock)).not.toThrow();
  });

  it("accepts a future in-range jsdom without changing the contract test", () => {
    const futureManifest = clone(manifest);
    const futureLock = clone(lock);
    futureManifest.devDependencies!.jsdom = "^32.0.0";
    futureLock.packages[""].devDependencies!.jsdom = "^32.0.0";
    const jsdom = futureLock.packages["node_modules/jsdom"];
    jsdom.version = "32.4.1";
    jsdom.resolved = "https://registry.npmjs.org/jsdom/-/jsdom-32.4.1.tgz";
    expect(() => validateJsdomContract(futureManifest, futureLock)).not.toThrow();
  });

  it("rejects a jsdom lock that is out of range or has a nested duplicate", () => {
    const mismatched = clone(lock);
    mismatched.packages["node_modules/jsdom"].version = "99.0.0";
    expect(() => validateJsdomContract(manifest, mismatched)).toThrow(/satisfy/);

    const duplicated = clone(lock);
    duplicated.packages["node_modules/example/node_modules/jsdom"] = clone(
      duplicated.packages["node_modules/jsdom"],
    );
    expect(() => validateJsdomContract(manifest, duplicated)).toThrow(/one root jsdom tree/);
  });

  it("keeps production-reachable optional native packages out of the dev-only tree", () => {
    expect(() => validateProductionNativeContract(lock)).not.toThrow();

    const devOnly = clone(lock);
    devOnly.packages["node_modules/@img/sharp-linux-x64"].dev = true;
    expect(() => validateProductionNativeContract(devOnly)).toThrow(/must not be dev-only/);
  });

  it("retains libc selectors and registry integrity for platform-native packages", () => {
    const missingLibc = clone(lock);
    delete missingLibc.packages["node_modules/@img/sharp-linux-x64"].libc;
    expect(() => validateProductionNativeContract(missingLibc)).toThrow(/must select glibc/);

    const missingIntegrity = clone(lock);
    delete missingIntegrity.packages["node_modules/@next/swc-linux-x64-gnu"].integrity;
    expect(() => validateProductionNativeContract(missingIntegrity)).toThrow(/sha512 integrity/);
  });

  it("reads this checkout when Vitest is launched from another directory", () => {
    if (process.env.PACKAGE_LOCK_CWD_PROBE === "1") {
      expect(() => validateJsdomContract(manifest, lock)).not.toThrow();
      return;
    }

    const otherDirectory = mkdtempSync(join(tmpdir(), "conference-os-lock-cwd-"));
    try {
      const vitestCli = fileURLToPath(
        new URL("../../node_modules/vitest/vitest.mjs", import.meta.url),
      );
      const result = spawnSync(
        process.execPath,
        [vitestCli, "run", "--root", repoRoot, "--maxWorkers=2", testPath, "-t", "reads this checkout"],
        {
          cwd: otherDirectory,
          encoding: "utf8",
          env: { ...process.env, PACKAGE_LOCK_CWD_PROBE: "1" },
          timeout: 15_000,
        },
      );
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    } finally {
      rmSync(otherDirectory, { recursive: true });
    }
  });
});
