/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PROD_ENDPOINT, PINNED_ENDPOINT, DEMO_ENDPOINT, identifiers } from "../tests/fixtures/operator-identifiers.mjs";
import "../tests/fixtures/operator-identifiers.mjs";


import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseArgs,
  parseGitBranchFromAliases,
  selectNeonTarget,
  extractDatabaseHostname,
  redactDatabaseUrl,
  isProtectedDatabaseUrl,
  loadInstallMap,
  getInstallConfig,
  resolveDeploymentDatabaseUrl,
} from "./resolve-deployment-database-url.mjs";
import {
  ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
  resolveProtectedDatabaseHosts,
} from "./protected-database-hosts.mjs";
import { isProductionDatabaseHost } from "./database-env-guard.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAP = path.join(ROOT, "config", "install-database-map.json");

test("parseArgs accepts deployment ref and flags", () => {
  const a = parseArgs(["dpl_abc", "--host-only", "--json"]);
  assert.equal(a.ref, "dpl_abc");
  assert.equal(a.hostOnly, true);
  assert.equal(a.json, true);
});

test("parseArgs project + branch + target", () => {
  const a = parseArgs([
    "--project",
    "conference-os-ata",
    "--branch",
    "ata/upgrade",
    "--target",
    "preview",
  ]);
  assert.equal(a.project, "conference-os-ata");
  assert.equal(a.branch, "ata/upgrade");
  assert.equal(a.target, "preview");
  assert.equal(a.ref, null);
});

test("parseArgs rejects bad target", () => {
  assert.throws(() => parseArgs(["--target", "staging"]), /production\|preview/);
});

test("parseGitBranchFromAliases recovers ata/release", () => {
  const branch = parseGitBranchFromAliases(
    ["conference-os-vercel-git-ata-release-the-aie.vercel.app"],
    "conference-os-ata",
  );
  assert.equal(branch, "ata/release");
});

test("parseGitBranchFromAliases takes install prefixes from the map, not a literal", () => {
  const map = {
    installs: {
      "conference-os-foo": { vercelProject: "conference-os-foo", branchPrefix: "foo/" },
      "conference-os-bar": { vercelProject: "conference-os-bar", branchPrefix: null },
    },
  };
  assert.equal(
    parseGitBranchFromAliases(["conference-os-foo-git-foo-upgrade-the-aie.vercel.app"], "conference-os-foo", map),
    "foo/upgrade",
  );
  // `ata-` is only a prefix when the map says so.
  assert.equal(
    parseGitBranchFromAliases(["conference-os-foo-git-ata-release-the-aie.vercel.app"], "conference-os-foo", map),
    "ata-release",
  );
});

test("the alias parser source names no install literal", () => {
  const source = parseGitBranchFromAliases.toString();
  assert.doesNotMatch(source, /["'`]ata[-/"'`]/);
});

test("parseGitBranchFromAliases recovers feat prefix", () => {
  const branch = parseGitBranchFromAliases([
    "https://conference-os-vercel-git-feat-foo-bar-the-aie.vercel.app",
  ]);
  assert.equal(branch, "feat/foo-bar");
});

test("parseGitBranchFromAliases returns null when no git alias", () => {
  assert.equal(parseGitBranchFromAliases(["conference-os-ata.vercel.app"]), null);
  assert.equal(parseGitBranchFromAliases(null), null);
});

test("loadInstallMap + getInstallConfig", () => {
  const map = loadInstallMap(MAP);
  const ata = getInstallConfig(map, "conference-os-ata");
  assert.equal(ata.pinBranch, "ata/release");
  assert.equal(ata.neon.production.projectId, identifiers.pinnedProject);
  assert.throws(() => getInstallConfig(map, "nope"), /Unknown Vercel project/);
});

test("selectNeonTarget production uses production branch", () => {
  const map = loadInstallMap(MAP);
  const ata = getInstallConfig(map, "conference-os-ata");
  const t = selectNeonTarget(ata, { target: "production", gitBranch: "ata/x" });
  assert.equal(t.branch, "main");
  assert.equal(t.strategy, "neon-production-branch");
  assert.equal(t.projectId, identifiers.pinnedProject);
});

test("selectNeonTarget prefers live preview/<branch> when listed", () => {
  const map = loadInstallMap(MAP);
  const ata = getInstallConfig(map, "conference-os-ata");
  const t = selectNeonTarget(ata, {
    target: "preview",
    gitBranch: "feat/917-schema",
    neonBranchNames: ["main", "preview/feat/917-schema", "dev"],
  });
  assert.equal(t.branch, "preview/feat/917-schema");
  assert.equal(t.strategy, "neon-preview-branch");
});

test("selectNeonTarget falls back to default preview branch when clone missing", () => {
  const map = loadInstallMap(MAP);
  const canonical = getInstallConfig(map, "conference-os-vercel");
  const t = selectNeonTarget(canonical, {
    target: "preview",
    gitBranch: "feat/missing",
    neonBranchNames: ["main", "demo"],
  });
  assert.equal(t.projectId, identifiers.canonicalPreviewProject);
  assert.equal(t.branch, "main");
  assert.equal(t.strategy, "neon-preview-default");
});

test("redactDatabaseUrl and extractDatabaseHostname", () => {
  const url =
    "postgresql://user:s3cret@ep-example-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
  assert.equal(extractDatabaseHostname(url), "ep-example-pooler.us-east-1.aws.neon.tech");
  assert.match(redactDatabaseUrl(url), /\*\*\*/);
  assert.doesNotMatch(redactDatabaseUrl(url), /s3cret/);
});

test("isProtectedDatabaseUrl matches config markers", () => {
  const prod =
    `postgresql://u:p@${PROD_ENDPOINT}-pooler.us-east-1.aws.neon.tech/db`;
  const nonprod =
    "postgresql://u:p@ep-example-nonprod-pooler.us-east-1.aws.neon.tech/db";
  assert.equal(isProtectedDatabaseUrl(prod), true);
  assert.equal(isProtectedDatabaseUrl(nonprod), false);
});

test("isProtectedDatabaseUrl leaves fictional remote and loopback hosts outside the denylist (#1483)", () => {
  assert.equal(
    isProtectedDatabaseUrl(
      "postgresql://u:p@ep-example-nonprod-pooler.us-east-1.aws.neon.tech/db",
    ),
    false,
  );
  assert.equal(
    isProtectedDatabaseUrl("postgresql://u:p@localhost:5432/conference_os"),
    false,
  );
  assert.equal(
    isProtectedDatabaseUrl("postgresql://u:p@127.0.0.1:5432/conference_os"),
    false,
  );
  // A full-width-dot homoglyph of the fictional remote host is not a
  // production fingerprint (denylist stays quiet) but is also not
  // proven-safe: strict mode must refuse it. IDNA-on-allowlist accepted
  // this; the pre-IDNA allowlist does not.
  const fullWidthDotSafe =
    "postgresql://u:p@ep-example-nonprod-pooler．us-east-1．aws．neon．tech/db";
  assert.equal(isProtectedDatabaseUrl(fullWidthDotSafe), false);
  assert.equal(isProductionDatabaseHost(fullWidthDotSafe), true);
});

test("extractDatabaseHostname follows driver host= precedence (#1470)", () => {
  const bypass =
    `postgresql://u:p@safe.example/db?host=${PROD_ENDPOINT}-pooler.us-east-1.aws.neon.tech`;
  assert.equal(
    extractDatabaseHostname(bypass),
    `${PROD_ENDPOINT}-pooler.us-east-1.aws.neon.tech`,
  );
  assert.equal(isProtectedDatabaseUrl(bypass), true);
});

test("isProtectedDatabaseUrl refuses options=endpoint= production behind a safe authority (#1470 round 3)", () => {
  const url =
    `postgresql://u:p@ep-example-nonprod-pooler.us-east-2.aws.neon.tech/db?options=endpoint%3D${PROD_ENDPOINT}`;
  assert.equal(
    extractDatabaseHostname(url),
    "ep-example-nonprod-pooler.us-east-2.aws.neon.tech",
  );
  assert.equal(isProtectedDatabaseUrl(url), true);
});

test("isProtectedDatabaseUrl treats demo production as protected (#1470)", () => {
  const demo =
    `postgresql://u:p@${DEMO_ENDPOINT}.us-east-1.aws.neon.tech/app`;
  const demoPooler =
    `postgresql://u:p@${DEMO_ENDPOINT}-pooler.us-east-1.aws.neon.tech/app`;
  const demoHostParam =
    `postgresql://u:p@safe.example/app?host=${DEMO_ENDPOINT}.us-east-1.aws.neon.tech`;
  const demoEndpoint =
    `postgresql://u:p@ep-example-nonprod-pooler.us-east-1.aws.neon.tech/app?options=endpoint%3D${DEMO_ENDPOINT}`;
  assert.equal(isProtectedDatabaseUrl(demo), true);
  assert.equal(isProtectedDatabaseUrl(demoPooler), true);
  assert.equal(isProtectedDatabaseUrl(demoHostParam), true);
  assert.equal(isProtectedDatabaseUrl(demoEndpoint), true);
});

test("isProtectedDatabaseUrl still matches both canonical production endpoints", () => {
  assert.equal(
    isProtectedDatabaseUrl(
      `postgresql://u:p@${PROD_ENDPOINT}.us-east-1.aws.neon.tech/app`,
    ),
    true,
  );
  assert.equal(
    isProtectedDatabaseUrl(
      `postgresql://u:p@${PINNED_ENDPOINT}.us-east-1.aws.neon.tech/app`,
    ),
    true,
  );
});

test("isProtectedDatabaseUrl treats absent DATABASE_URL as unprotected (#1484)", () => {
  assert.equal(isProtectedDatabaseUrl(undefined), false);
  assert.equal(isProtectedDatabaseUrl(null), false);
  assert.equal(isProtectedDatabaseUrl(""), false);
});

test("isProtectedDatabaseUrl fails closed on whitespace-only DATABASE_URL (#1484)", () => {
  assert.equal(isProtectedDatabaseUrl("   "), true);
  assert.equal(isProtectedDatabaseUrl("\t"), true);
  assert.equal(isProtectedDatabaseUrl("\n"), true);
});

test("isProtectedDatabaseUrl fails closed on garbage-text DATABASE_URL (#1484)", () => {
  assert.equal(isProtectedDatabaseUrl("not a url at all"), true);
});

test("isProtectedDatabaseUrl still leaves a parseable non-production URL unprotected (#1484)", () => {
  assert.equal(
    isProtectedDatabaseUrl(
      "postgresql://u:p@ep-example-nonprod-pooler.us-east-1.aws.neon.tech/db",
    ),
    false,
  );
});

test("isProtectedDatabaseUrl default host set is a superset of resolveProtectedDatabaseHosts", () => {
  const migrateDeploy = resolveProtectedDatabaseHosts();
  assert.ok(migrateDeploy.length > 0, "migrate-deploy set must be non-empty");

  for (const marker of migrateDeploy) {
    const url = `postgresql://u:p@${marker}.us-east-1.aws.neon.tech/app`;
    assert.equal(
      isProtectedDatabaseUrl(url),
      true,
      `default set must still match migrate-deploy host ${marker}`,
    );
  }

  const extra = ALL_PRODUCTION_ENDPOINT_FINGERPRINTS.filter((fp) => {
    const key = String(fp).toLowerCase();
    return !migrateDeploy.some((h) => String(h).toLowerCase() === key);
  });
  assert.ok(
    extra.length > 0,
    "ALL_PRODUCTION_ENDPOINT_FINGERPRINTS must contain fingerprints beyond the migrate-deploy set",
  );
  for (const marker of extra) {
    const url = `postgresql://u:p@${marker}.us-east-1.aws.neon.tech/app`;
    assert.equal(
      isProtectedDatabaseUrl(url),
      true,
      `default set must include production fingerprint ${marker} omitted from migrate-deploy`,
    );
  }
});

test("resolveDeploymentDatabaseUrl uses neonctl strategy via deps", () => {
  const map = loadInstallMap(MAP);
  const result = resolveDeploymentDatabaseUrl(
    {
      ref: "dpl_test",
      project: null,
      branch: null,
      target: null,
      scope: "the-aie",
      mapPath: MAP,
      hostOnly: false,
      json: false,
      exportName: null,
      pooled: true,
      neonProjectId: null,
      neonBranch: null,
      help: false,
      allowProtected: false,
    },
    {
      loadMap: () => map,
      inspect: () => ({
        id: "dpl_test",
        name: "conference-os-ata",
        url: "conference-os-ata-xxx.vercel.app",
        target: "preview",
        readyState: "READY",
        aliases: ["conference-os-ata-git-ata-upgrade-test-the-aie.vercel.app"],
      }),
      listBranches: () => ["main", "preview/ata/upgrade-test"],
      connectionString: ({ projectId, branch }) => {
        assert.equal(projectId, identifiers.pinnedProject);
        assert.equal(branch, "preview/ata/upgrade-test");
        return "postgresql://u:p@ep-preview-clone.neon.tech/neondb";
      },
    },
  );
  assert.equal(result.host, "ep-preview-clone.neon.tech");
  assert.equal(result.neon.strategy, "neon-preview-branch");
  assert.equal(result.vercelProject, "conference-os-ata");
  assert.equal(result.gitBranch, "ata/upgrade-test");
  assert.match(result.strategy, /neonctl-connection-string/);
});

test("resolveDeploymentDatabaseUrl explicit neon override", () => {
  const result = resolveDeploymentDatabaseUrl(
    {
      ref: null,
      project: null,
      branch: null,
      target: "preview",
      scope: "the-aie",
      mapPath: MAP,
      hostOnly: false,
      json: false,
      exportName: null,
      pooled: true,
      neonProjectId: identifiers.canonicalPreviewProject,
      neonBranch: "main",
      help: false,
      allowProtected: false,
    },
    {
      connectionString: ({ projectId, branch }) => {
        assert.equal(projectId, identifiers.canonicalPreviewProject);
        assert.equal(branch, "main");
        return "postgresql://u:p@ep-nonprod.neon.tech/neondb";
      },
    },
  );
  assert.equal(result.neon.strategy, "explicit-override");
  assert.equal(result.host, "ep-nonprod.neon.tech");
});
