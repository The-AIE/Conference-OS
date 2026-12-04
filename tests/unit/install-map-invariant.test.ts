/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Locks the invariant from #2412: the committed config/install-database-map.json
// fixes the install topology in both twins. #539 resolves mandatory private
// identifier slots; replacement-map env flags still cannot remove an install.

import { resolveOperatorIdentifiers } from "../../scripts/lib/operator-identifiers.mjs";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import template from "../../config/install-database-map.json";
import {
  assertBuildDatabaseIsolation as assertBuildDatabaseIsolationMjs,
  isProductionDatabaseHost as isProductionDatabaseHostMjs,
  validateNonProductionDatabaseIsolation as validateMjs,
} from "../../scripts/database-env-guard.mjs";
import * as mjsHosts from "../../scripts/protected-database-hosts.mjs";
import {
  isProductionDatabaseHost,
  validateNonProductionDatabaseIsolation,
} from "@/lib/database-url";
import * as tsHostsAccessors from "@/lib/protected-database-hosts";

const tsHosts = { ...tsHostsAccessors,
  ALL_PRODUCTION_ENDPOINT_FINGERPRINTS: tsHostsAccessors.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS(),
  DEFAULT_PROTECTED_DATABASE_HOSTS: tsHostsAccessors.DEFAULT_PROTECTED_DATABASE_HOSTS(),
  PRODUCTION_DATABASE_HOST_MARKER: tsHostsAccessors.PRODUCTION_DATABASE_HOST_MARKER(),
};

const committedMap = resolveOperatorIdentifiers(template);

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const FORGED_ONLY = "ep-forged-only-0001";

const installs = Object.entries(committedMap.installs) as Array<
  [string, { neon: { production: { endpointFingerprint: string } } }]
>;

const sorted = (values: readonly string[]) =>
  [...values].map((value) => value.toLowerCase()).sort();

// Expected sets are derived from committed topology and explicit fictional IDs; a hardcoded
// extra (or missing) host in either twin makes the equality fail.
const EXPECTED_ALL = sorted(
  installs.map(([, install]) => install.neon.production.endpointFingerprint),
);
const EXPECTED_DEFAULT = sorted(
  Object.values(committedMap.installs)
    .filter(
      (install: { slug?: string; pinBranch?: string | null }) =>
        install.slug === "canonical" ||
        (install.pinBranch != null && String(install.pinBranch).trim() !== ""),
    )
    .map((install) => install.neon.production.endpointFingerprint),
);

function hostsFor(fingerprint: string): string[] {
  return [
    `${fingerprint}.us-east-2.aws.neon.tech`,
    `${fingerprint}-pooler.us-east-2.aws.neon.tech`,
  ];
}

function urlFor(host: string): string {
  return `postgresql://user:pass@${host}/neondb?sslmode=require`;
}

describe("every committed production fingerprint is protected", () => {
  it("is non-empty and present in both twins' derived sets", () => {
    expect(installs.length).toBeGreaterThan(0);
    for (const [key, install] of installs) {
      const fingerprint = install.neon.production.endpointFingerprint;
      expect(fingerprint, key).toBeTruthy();
      expect(tsHosts.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS, key).toContain(
        fingerprint,
      );
      expect(mjsHosts.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS, key).toContain(
        fingerprint,
      );
    }
    // Exactly the map-derived sets, nothing more and nothing less.
    expect(sorted(tsHosts.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS)).toEqual(
      EXPECTED_ALL,
    );
    expect(sorted(mjsHosts.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS)).toEqual(
      EXPECTED_ALL,
    );
    expect(sorted(tsHosts.DEFAULT_PROTECTED_DATABASE_HOSTS)).toEqual(
      EXPECTED_DEFAULT,
    );
    expect(sorted(mjsHosts.DEFAULT_PROTECTED_DATABASE_HOSTS)).toEqual(
      EXPECTED_DEFAULT,
    );
    expect(sorted(mjsHosts.resolveProtectedDatabaseHosts({}))).toEqual(
      EXPECTED_DEFAULT,
    );
    expect(sorted(tsHosts.resolveProtectedDatabaseHosts({}))).toEqual(
      EXPECTED_DEFAULT,
    );
    expect(mjsHosts.PRODUCTION_DATABASE_HOST_MARKER).toBe(
      tsHosts.PRODUCTION_DATABASE_HOST_MARKER,
    );
  });

  it("matches pooled and direct hosts in both twins", () => {
    for (const [key, install] of installs) {
      for (const host of hostsFor(
        install.neon.production.endpointFingerprint,
      )) {
        const hosts = [...tsHosts.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS];
        expect(
          tsHosts.matchesProtectedDatabaseHost(host, hosts),
          `${key} ts ${host}`,
        ).toBe(true);
        expect(
          mjsHosts.matchesProtectedDatabaseHost(host, [
            ...mjsHosts.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
          ]),
          `${key} mjs ${host}`,
        ).toBe(true);
      }
    }
  });

  it("is refused outside Production by every guard, in both twins", () => {
    for (const [key, install] of installs) {
      for (const host of hostsFor(
        install.neon.production.endpointFingerprint,
      )) {
        const url = urlFor(host);
        const label = `${key} ${host}`;
        expect(isProductionDatabaseHost(url), label).toBe(true);
        expect(isProductionDatabaseHostMjs(url), label).toBe(true);
        for (const vercelEnv of ["preview", "development", undefined]) {
          expect(
            validateNonProductionDatabaseIsolation(url, { vercelEnv }),
            `${label} ts ${vercelEnv}`,
          ).toEqual(expect.any(String));
          expect(
            validateMjs(url, { vercelEnv }),
            `${label} mjs ${vercelEnv}`,
          ).toEqual(expect.any(String));
        }
        expect(
          () => assertBuildDatabaseIsolationMjs(url, "preview", {}),
          label,
        ).toThrow();
        expect(
          () => assertBuildDatabaseIsolationMjs(url, undefined, {}),
          label,
        ).toThrow();
      }
    }
  });

  it("does not shrink when PROTECTED_DATABASE_HOSTS names a single other host", () => {
    const env = { PROTECTED_DATABASE_HOSTS: "ep-some-other-host" };
    for (const resolve of [
      tsHosts.resolveProtectedDatabaseHosts,
      mjsHosts.resolveProtectedDatabaseHosts,
    ]) {
      const resolved = resolve(env);
      for (const host of tsHosts.DEFAULT_PROTECTED_DATABASE_HOSTS) {
        expect(resolved).toContain(host);
      }
      expect(resolved).toContain("ep-some-other-host");
    }
  });
});

function derivedSetsInSubprocess(extraEnv: Record<string, string>): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const script = `
    import("./scripts/protected-database-hosts.mjs").then((m) => {
      console.log(JSON.stringify({
        all: [...m.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS].sort(),
        hosts: [...m.resolveProtectedDatabaseHosts()].sort(),
        marker: m.PRODUCTION_DATABASE_HOST_MARKER,
      }));
    });
  `;
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value == null) continue;
    if (key.startsWith("INSTALL_DATABASE_MAP_")) continue;
    if (key === "PROTECTED_DATABASE_HOSTS") continue;
    env[key] = value;
  }
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: ROOT,
    env: { ...env, ...extraEnv } as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe("the environment cannot change the protected set", () => {
  it("is byte-identical with and without a forged map and every test-runner flag", () => {
    const forged = JSON.stringify({
      installs: {
        "conference-os-vercel": {
          slug: "canonical",
          neon: { production: { endpointFingerprint: FORGED_ONLY } },
        },
      },
    });
    const clean = derivedSetsInSubprocess({});
    const hostile = derivedSetsInSubprocess({
      VERCEL: "1",
      CI: "true",
      VITEST: "1",
      NODE_ENV: "test",
      INSTALL_DATABASE_MAP_JSON: forged,
    });
    expect(clean.status, clean.stderr).toBe(0);
    expect(hostile.status, hostile.stderr).toBe(0);
    expect(hostile.stdout).toBe(clean.stdout);
    expect(hostile.stdout).not.toContain(FORGED_ONLY);
    const parsed = JSON.parse(clean.stdout);
    expect(parsed.all).toEqual(EXPECTED_ALL);
    expect(parsed.hosts).toEqual(EXPECTED_DEFAULT);
    for (const [, install] of installs) {
      expect(hostile.stdout).toContain(
        install.neon.production.endpointFingerprint,
      );
    }
  });

  it("exits non-zero on import when the committed file is missing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "install-map-missing-"));
    mkdirSync(path.join(dir, "scripts"));
    copyFileSync(
      path.join(ROOT, "scripts/protected-database-hosts.mjs"),
      path.join(dir, "scripts/protected-database-hosts.mjs"),
    );
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        'import("./scripts/protected-database-hosts.mjs").then(() => console.log("loaded"))',
      ],
      {
        cwd: dir,
        env: {
          ...process.env,
          INSTALL_DATABASE_MAP_JSON: JSON.stringify(committedMap),
        } as NodeJS.ProcessEnv,
        encoding: "utf8",
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("loaded");
  });
});

describe("the TypeScript twin keeps its bundled static import", () => {
  const source = readFileSync(
    path.join(ROOT, "src/lib/protected-database-hosts.ts"),
    "utf8",
  );

  it("statically imports the committed map", () => {
    expect(source).toMatch(
      /import\s+installDatabaseMap\s+from\s+["']\.\.\/\.\.\/config\/install-database-map\.json["']/,
    );
  });

  it("reads nothing from disk, cwd or the loader env vars", () => {
    for (const forbidden of [
      "readFileSync",
      "existsSync",
      "process.cwd",
      "INSTALL_DATABASE_MAP_",
    ]) {
      expect(source, forbidden).not.toContain(forbidden);
    }
  });
});
