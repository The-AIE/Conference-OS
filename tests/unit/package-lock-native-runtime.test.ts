// Copyright (c) 2026 Mark R. Hinkle
// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type LockPackage = {
  dev?: boolean;
  integrity?: string;
  libc?: string[];
  optional?: boolean;
  resolved?: string;
  version?: string;
};

type PackageLock = {
  packages: Record<string, LockPackage & { devDependencies?: Record<string, string> }>;
};

const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as PackageLock;
const packages = lock.packages;

const productionNativePatterns = [
  /^node_modules\/@esbuild\//,
  /^node_modules\/@img\/sharp-/,
  /^node_modules\/@next\/(?:safe-image-optimization|swc)-/,
  /^node_modules\/@rolldown\/binding-/,
  /^node_modules\/lightningcss-(?:android|darwin|freebsd|linux|win32)/,
  /^node_modules\/@emnapi\/runtime$/,
];

const libcNativePatterns = [
  /^node_modules\/@fallow-cli\/linux-/,
  /^node_modules\/@img\/sharp-(?:libvips-)?linux/,
  /^node_modules\/@next\/(?:safe-image-optimization|swc)-linux-/,
  /^node_modules\/@rolldown\/binding-linux-/,
  /^node_modules\/@tailwindcss\/oxide-linux-/,
  /^node_modules\/lightningcss-linux-/,
];

function entriesMatching(patterns: RegExp[]) {
  return Object.entries(packages).filter(([path]) => patterns.some((pattern) => pattern.test(path)));
}

function expectedLibc(path: string): "glibc" | "musl" {
  return path.includes("musl") ? "musl" : "glibc";
}

describe("package lock native runtime contract", () => {
  it("keeps the manifest and lock on jsdom 31 without a stale jsdom 30 tree", () => {
    expect(packages[""].devDependencies?.jsdom).toBe("^31.0.1");
    expect(packages["node_modules/jsdom"]?.version).toBe("31.0.1");
    expect(packages["node_modules/jsdom"]?.resolved).toMatch(
      /^https:\/\/registry\.npmjs\.org\/jsdom\/-\/jsdom-31\.0\.1\.tgz$/,
    );
    expect(packages["node_modules/jsdom"]?.integrity).toMatch(/^sha512-/);

    const staleJsdomPackages = Object.entries(packages).filter(
      ([path, metadata]) =>
        path.startsWith("node_modules/jsdom") &&
        (metadata.version?.startsWith("30.") || metadata.resolved?.includes("/jsdom-30.")),
    );
    expect(staleJsdomPackages).toEqual([]);
  });

  it("keeps production-reachable optional native packages out of the dev-only tree", () => {
    const nativePackages = entriesMatching(productionNativePatterns);
    expect(nativePackages.length).toBeGreaterThan(30);

    for (const [path, metadata] of nativePackages) {
      expect(metadata.optional, path).toBe(true);
      expect(metadata.dev, path).not.toBe(true);
      expect(metadata.resolved, path).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(metadata.integrity, path).toMatch(/^sha512-/);
    }
  });

  it("retains libc selectors and registry integrity for platform-native packages", () => {
    const nativePackages = entriesMatching(libcNativePatterns).filter(
      ([path]) => !path.endsWith("-gnueabihf"),
    );
    expect(nativePackages.length).toBeGreaterThan(40);

    for (const [path, metadata] of nativePackages) {
      expect(metadata.libc, path).toEqual([expectedLibc(path)]);
      expect(metadata.resolved, path).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(metadata.integrity, path).toMatch(/^sha512-/);
    }
  });
});
