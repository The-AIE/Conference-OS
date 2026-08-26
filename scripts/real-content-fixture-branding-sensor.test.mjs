/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createHash } from "node:crypto";

import { listRealContentSourcePaths } from "./lib/seed-fixture-guards.mjs";
import {
  carriesFixtureBranding,
  collectJsonStrings,
  findFixtureBrandingInRealContent,
  formatDigestErrors,
  formatFixtureBrandingErrors,
  runRealContentFixtureBrandingSensor,
  verifyRealContentDigests,
} from "./real-content-fixture-branding-sensor.mjs";
import {
  updateRealContentManifestDigests,
} from "./update-real-content-manifest-digests.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CI_WORKFLOW = path.join(ROOT, ".github", "workflows", "ci.yml");
const SENSOR_REL = "scripts/real-content-fixture-branding-sensor.mjs";

describe("real-content-fixture-branding-sensor (#1465)", () => {
  it("collectJsonStrings walks nested objects and arrays", () => {
    const strings = collectJsonStrings({
      a: "alpha",
      nested: { b: "beta", list: ["gamma", { c: "delta" }] },
      empty: "",
      n: 1,
      flag: true,
    });
    assert.deepEqual([...strings].sort(), ["", "alpha", "beta", "delta", "gamma"]);
  });

  it("carriesFixtureBranding matches allowlist exact and Seed Speaker Co prefix", () => {
    assert.equal(carriesFixtureBranding("Seed Fixture Co"), true);
    assert.equal(carriesFixtureBranding("Demo Corp"), true);
    assert.equal(carriesFixtureBranding("Seed Speaker Co (alice)"), true);
    assert.equal(carriesFixtureBranding("Mistral AI"), false);
    assert.equal(carriesFixtureBranding("IBM"), false);
    assert.equal(carriesFixtureBranding(""), false);
    assert.equal(carriesFixtureBranding("   "), false);
    assert.equal(carriesFixtureBranding(null), false);
  });

  it("FAILS when an injected temp fixture plants fixture branding", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "real-content-sensor-"));
    const rel = "prisma/seed-data/planted-fixture.json";
    mkdirSync(path.join(dir, "prisma", "seed-data"), { recursive: true });
    writeFileSync(
      path.join(dir, rel),
      JSON.stringify(
        [
          {
            name: "Planted Speaker",
            company: "Seed Fixture Co",
            bio: "Works at a real lab.",
          },
        ],
        null,
        2
      ),
      "utf8"
    );

    const findings = findFixtureBrandingInRealContent({
      root: dir,
      paths: [rel],
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, rel);
    assert.equal(findings[0].value, "Seed Fixture Co");

    const errors = [];
    const code = runRealContentFixtureBrandingSensor({
      root: dir,
      paths: [rel],
      log: () => {},
      error: (line) => errors.push(line),
    });
    assert.equal(code, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^::error::/);
    assert.match(errors[0], /planted-fixture\.json/);
    assert.match(errors[0], /Seed Fixture Co/);
    assert.match(
      formatFixtureBrandingErrors(findings)[0],
      /carries fixture branding "Seed Fixture Co"/
    );
  });

  it("FAILS on Seed Speaker Co (slug) planted in an injected path list", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "real-content-sensor-prefix-"));
    const rel = "archive/planted.json";
    mkdirSync(path.join(dir, "archive"), { recursive: true });
    writeFileSync(
      path.join(dir, rel),
      JSON.stringify({ company: "Seed Speaker Co (planted-slug)" }),
      "utf8"
    );

    const findings = findFixtureBrandingInRealContent({
      root: dir,
      paths: [rel],
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].value, "Seed Speaker Co (planted-slug)");
  });

  it("PASSES on the real tree's manifest-listed files", () => {
    const listed = listRealContentSourcePaths();
    assert.ok(listed.length > 0, "manifest must list at least one path");

    const findings = findFixtureBrandingInRealContent();
    assert.deepEqual(
      findings,
      [],
      `real archive carries fixture branding:\n${formatFixtureBrandingErrors(
        findings
      )
        .map((l) => `  - ${l}`)
        .join("\n")}`
    );

    const logs = [];
    const code = runRealContentFixtureBrandingSensor({
      log: (line) => logs.push(line),
      error: (line) => logs.push(line),
    });
    assert.equal(code, 0);
    assert.match(logs.join("\n"), /PASS/);
  });

  it("quality job wires the sensor as a named step", () => {
    const ci = readFileSync(CI_WORKFLOW, "utf8");
    assert.match(ci, /node scripts\/real-content-fixture-branding-sensor\.mjs/);
    assert.match(ci, /Real-content archive rejects fixture branding/);
    assert.match(
      readFileSync(path.join(ROOT, SENSOR_REL), "utf8"),
      /listRealContentSourcePaths/
    );
  });
});

/**
 * Temp archive + manifest shaped like the real-content paths list.
 * Does not touch prisma/seed-data/**.
 *
 * @param {unknown} archiveValue
 */
function makeDigestTree(archiveValue) {
  const dir = mkdtempSync(path.join(tmpdir(), "real-content-digest-"));
  const rel = "prisma/seed-data/speakers-archive.json";
  mkdirSync(path.join(dir, "prisma", "seed-data"), { recursive: true });
  mkdirSync(path.join(dir, "src", "lib"), { recursive: true });
  const archivePath = path.join(dir, rel);
  writeFileSync(archivePath, JSON.stringify(archiveValue, null, 2) + "\n");
  const manifestRel = "src/lib/seed-real-content-manifest.json";
  const manifest = {
    description: "test real-content manifest",
    provenanceNotes: ["sourced archive, not a fixture"],
    paths: [rel],
  };
  writeFileSync(
    path.join(dir, manifestRel),
    JSON.stringify(manifest, null, 2) + "\n"
  );
  return { dir, rel, manifestRel, archivePath };
}

function independentSha256(absPath) {
  return createHash("sha256").update(readFileSync(absPath)).digest("hex");
}

describe("real-content digest verification (#1479 / #1576)", () => {
  it("unacknowledged fabrication is caught; updater-run fabrication is not", () => {
    const original = [
      {
        name: "Ada Lovelace",
        company: "Mistral AI",
        bio: "Mathematician.",
      },
    ];
    const { dir, rel, archivePath } = makeDigestTree(original);

    const written = updateRealContentManifestDigests({
      root: dir,
      log: () => {},
    });
    assert.equal(written[rel], independentSha256(archivePath));

    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        paths: [rel],
        log: () => {},
        error: () => {},
      }),
      0
    );

    const fabricated = [
      ...original,
      {
        name: "Invented Speaker",
        company: "Anthropic",
        bio: "Does not exist.",
      },
    ];
    writeFileSync(
      archivePath,
      JSON.stringify(fabricated, null, 2) + "\n"
    );

    assert.equal(carriesFixtureBranding("Anthropic"), false);
    const branding = findFixtureBrandingInRealContent({
      root: dir,
      paths: [rel],
    });
    assert.deepEqual(
      branding,
      [],
      "fixture-branding check must not catch a fabricated speaker at a real company"
    );

    const digestFindings = verifyRealContentDigests({
      root: dir,
      paths: [rel],
    });
    assert.equal(digestFindings.length, 1);
    assert.equal(digestFindings[0].file, rel);
    assert.equal(digestFindings[0].reason, "digest-mismatch");

    const errors = [];
    const code = runRealContentFixtureBrandingSensor({
      root: dir,
      paths: [rel],
      log: () => {},
      error: (line) => errors.push(line),
    });
    assert.equal(code, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^::error::/);
    assert.match(errors[0], /speakers-archive\.json/);
    assert.match(errors[0], /digest does not match/);
    assert.doesNotMatch(errors.join("\n"), /[a-f0-9]{64}/);

    updateRealContentManifestDigests({ root: dir, log: () => {} });
    const afterAck = [];
    const ackCode = runRealContentFixtureBrandingSensor({
      root: dir,
      paths: [rel],
      log: (line) => afterAck.push(line),
      error: (line) => afterAck.push(line),
    });
    assert.equal(ackCode, 0);
    assert.match(afterAck.join("\n"), /PASS/);
  });

  it("missing digest entry fails closed, not a silent pass", () => {
    const { dir, rel } = makeDigestTree([
      { name: "Ada Lovelace", company: "Mistral AI" },
    ]);

    const findings = verifyRealContentDigests({
      root: dir,
      paths: [rel],
      digests: {},
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, rel);
    assert.equal(findings[0].reason, "missing-digest");
    assert.match(
      formatDigestErrors(findings)[0],
      /has no recorded digest in the real-content manifest/
    );

    const errors = [];
    const code = runRealContentFixtureBrandingSensor({
      root: dir,
      paths: [rel],
      digests: {},
      log: () => {},
      error: (line) => errors.push(line),
    });
    assert.equal(code, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^::error::/);
    assert.match(errors[0], /has no recorded digest/);
    assert.doesNotMatch(errors.join("\n"), /[a-f0-9]{64}/);
  });

  it("reports branding and digest findings together without short-circuit", () => {
    const { dir, rel, archivePath } = makeDigestTree([
      { name: "Ada Lovelace", company: "Mistral AI" },
    ]);
    const stale = independentSha256(archivePath);
    writeFileSync(
      archivePath,
      JSON.stringify({ company: "Seed Fixture Co" }, null, 2) + "\n"
    );

    const errors = [];
    const code = runRealContentFixtureBrandingSensor({
      root: dir,
      paths: [rel],
      digests: { [rel]: stale },
      log: () => {},
      error: (line) => errors.push(line),
    });
    assert.equal(code, 1);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /carries fixture branding "Seed Fixture Co"/);
    assert.match(errors[1], /digest does not match/);
    assert.doesNotMatch(errors.join("\n"), /[a-f0-9]{64}/);
  });

  it("incidental re-formatting of the same JSON values trips the digest check", () => {
    const value = [{ name: "Ada Lovelace", company: "Mistral AI" }];
    const { dir, rel, archivePath } = makeDigestTree(value);
    updateRealContentManifestDigests({ root: dir, log: () => {} });

    writeFileSync(archivePath, JSON.stringify(value));

    const findings = verifyRealContentDigests({
      root: dir,
      paths: [rel],
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].reason, "digest-mismatch");
  });
});
