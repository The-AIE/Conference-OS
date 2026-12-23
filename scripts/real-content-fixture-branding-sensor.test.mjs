/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createHash } from "node:crypto";

import { listRealContentSourcePaths } from "./lib/seed-fixture-guards.mjs";
import {
  carriesFixtureBranding,
  carriesSampleArchiveResidue,
  collectJsonStrings,
  findFixtureBrandingInRealContent,
  findSampleArchiveResidue,
  formatDigestErrors,
  formatFixtureBrandingErrors,
  formatSampleArchiveResidueErrors,
  loadManifestDocument,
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
    assert.match(errors[0], /carries disallowed sample residue/);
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
    assert.ok(listed.includes("prisma/seed-data/speakers-2026.json"));
    assert.ok(listed.includes("prisma/seed-data/sessions-2026.json"));
    assert.ok(listed.includes("prisma/seed-data/past-events.json"));

    const speakers = JSON.parse(
      readFileSync(path.join(ROOT, "prisma/seed-data/speakers-2026.json"), "utf8")
    );
    assert.ok(
      speakers.some((row) => row.company === "Northstar Cognition Labs"),
      "the pass must be the Example Conf sample, not an empty file"
    );

    const residue = findSampleArchiveResidue();
    assert.deepEqual(
      residue,
      [],
      `sample archive carries residue:\n${formatSampleArchiveResidueErrors(residue)
        .map((line) => `  - ${line}`)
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

/**
 * @param {string} dir
 */
function runSensor(dir) {
  const errors = [];
  const logs = [];
  const code = runRealContentFixtureBrandingSensor({
    root: dir,
    log: (line) => logs.push(line),
    error: (line) => errors.push(line),
  });
  return { code, errors, logs };
}

/**
 * Record digests with the sanctioned updater, then return the sensor result.
 * Digest success must not hide an empty input.
 *
 * @param {string} dir
 */
function sealDigestsAndRun(dir) {
  updateRealContentManifestDigests({ root: dir, log: () => {} });
  return runSensor(dir);
}

describe("real-content digest verification (#1479 / #1576)", () => {
  it("unacknowledged byte drift is caught, and the digest updater does not bless a real employer", () => {
    const original = [
      {
        name: "Avery Quinn",
        company: "Northstar Cognition Labs",
        bio: "Fixture host.",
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

    assert.equal(carriesSampleArchiveResidue("Anthropic"), true);
    const residue = findSampleArchiveResidue({
      root: dir,
      paths: [rel],
    });
    assert.equal(residue.length, 1);
    assert.equal(residue[0].value, "Anthropic");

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
    assert.equal(errors.length, 2);
    assert.match(errors[0], /carries disallowed sample residue "Anthropic"/);
    assert.match(errors[1], /digest does not match/);
    assert.doesNotMatch(errors.join("\n"), /[a-f0-9]{64}/);

    updateRealContentManifestDigests({ root: dir, log: () => {} });
    const blessed = [];
    const blessedCode = runRealContentFixtureBrandingSensor({
      root: dir,
      paths: [rel],
      log: () => {},
      error: (line) => blessed.push(line),
    });
    assert.equal(
      blessedCode,
      1,
      "running the digest updater must not bless a real employer"
    );
    assert.match(blessed.join("\n"), /Anthropic/);
    assert.doesNotMatch(blessed.join("\n"), /digest does not match/);

    writeFileSync(archivePath, JSON.stringify(original, null, 2) + "\n");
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
      { name: "Avery Quinn", company: "Northstar Cognition Labs" },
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
      { name: "Avery Quinn", company: "Northstar Cognition Labs" },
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
    assert.match(errors[0], /carries disallowed sample residue "Seed Fixture Co"/);
    assert.match(errors[1], /digest does not match/);
    assert.doesNotMatch(errors.join("\n"), /[a-f0-9]{64}/);
  });

  it("incidental re-formatting of the same JSON values trips the digest check", () => {
    const value = [{ name: "Avery Quinn", company: "Northstar Cognition Labs" }];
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

describe("sample-archive residue and manifest fail-closed (#2235)", () => {
  it("allows the two Example Conf employers and rejects everything else in the class", () => {
    assert.equal(carriesSampleArchiveResidue("Northstar Cognition Labs"), false);
    assert.equal(carriesSampleArchiveResidue("Cascade Compute"), false);
    assert.equal(carriesSampleArchiveResidue("  northstar cognition labs  "), false);
    assert.equal(carriesSampleArchiveResidue("Demo Corp"), true);
    assert.equal(carriesSampleArchiveResidue("Seed Fixture Co"), true);
    assert.equal(carriesSampleArchiveResidue("Seed Speaker Co (avery-quinn)"), true);
    assert.equal(carriesSampleArchiveResidue("Mistral AI"), true);
    assert.equal(carriesSampleArchiveResidue("IBM"), true);
    assert.equal(carriesSampleArchiveResidue(""), false);
    assert.equal(carriesSampleArchiveResidue("   "), false);
    assert.equal(carriesSampleArchiveResidue(null), false);
    assert.equal(carriesFixtureBranding("Northstar Cognition Labs"), true);
    assert.equal(carriesFixtureBranding("Demo Corp"), true);
  });

  it("a missing manifest fails, and writing a valid one passes", () => {
    const { dir, rel, manifestRel, archivePath } = makeDigestTree([
      { company: "Northstar Cognition Labs" },
    ]);
    const manifestPath = path.join(dir, manifestRel);
    // makeDigestTree wrote a manifest. Remove it: cannot evaluate is not a pass.
    rmSync(manifestPath);
    assert.equal(loadManifestDocument(dir).error, "missing-manifest");
    const missing = [];
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        log: () => {},
        error: (line) => missing.push(line),
      }),
      1
    );
    assert.match(missing.join("\n"), /is missing/);

    writeFileSync(
      manifestPath,
      JSON.stringify({ paths: [rel], digests: {} }, null, 2) + "\n"
    );
    const noDigest = [];
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        log: () => {},
        error: (line) => noDigest.push(line),
      }),
      1
    );
    assert.match(noDigest.join("\n"), /has no recorded digest/);

    updateRealContentManifestDigests({ root: dir, log: () => {} });
    assert.equal(independentSha256(archivePath).length, 64);
    const logs = [];
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        log: (line) => logs.push(line),
        error: (line) => logs.push(line),
      }),
      0
    );
    assert.match(logs.join("\n"), /PASS/);
  });

  it("a malformed manifest fails, an empty path list fails, and a restored manifest passes", () => {
    const { dir, manifestRel } = makeDigestTree([
      { company: "Cascade Compute" },
    ]);
    const manifestPath = path.join(dir, manifestRel);
    const valid = readFileSync(manifestPath, "utf8");
    writeFileSync(manifestPath, "{not json");
    assert.equal(loadManifestDocument(dir).error, "malformed-manifest");
    const errors = [];
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        log: () => {},
        error: (line) => errors.push(line),
      }),
      1
    );
    assert.match(errors.join("\n"), /malformed/);

    writeFileSync(manifestPath, JSON.stringify({ paths: [] }));
    assert.equal(loadManifestDocument(dir).error, "empty-paths");
    const empty = [];
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        log: () => {},
        error: (line) => empty.push(line),
      }),
      1
    );
    assert.match(empty.join("\n"), /lists no paths/);

    writeFileSync(manifestPath, valid);
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    const logs = [];
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        log: (line) => logs.push(line),
        error: (line) => logs.push(line),
      }),
      0
    );
    assert.match(logs.join("\n"), /PASS/);
  });

  it("an unreadable listed file fails, and writing that file passes", () => {
    const missing = "prisma/seed-data/does-not-exist-sample.json";
    const findings = findSampleArchiveResidue({
      root: ROOT,
      paths: [missing],
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].reason, "unreadable");
    const errors = [];
    const code = runRealContentFixtureBrandingSensor({
      root: ROOT,
      paths: [missing],
      digests: { [missing]: "a".repeat(64) },
      log: () => {},
      error: (line) => errors.push(line),
    });
    assert.equal(code, 1);
    assert.match(errors.join("\n"), /could not be read/);

    const { dir, rel, archivePath } = makeDigestTree([
      { company: "Northstar Cognition Labs" },
    ]);
    rmSync(archivePath);
    const gone = [];
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        log: () => {},
        error: (line) => gone.push(line),
      }),
      1
    );
    assert.match(gone.join("\n"), /could not be read/);
    writeFileSync(
      archivePath,
      JSON.stringify([{ company: "Northstar Cognition Labs" }], null, 2) + "\n"
    );
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    const logs = [];
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        paths: [rel],
        log: (line) => logs.push(line),
        error: (line) => logs.push(line),
      }),
      0
    );
    assert.match(logs.join("\n"), /PASS/);
  });

  it("a retired-tenant identifier still fails after the digest updater runs", () => {
    const clean = [{ company: "Northstar Cognition Labs", site: "https://example.org" }];
    const { dir, rel, archivePath } = makeDigestTree(clean);
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        paths: [rel],
        log: () => {},
        error: () => {},
      }),
      0
    );

    const planted = [{ company: "Northstar Cognition Labs", site: "https://2026.allthingsai.org" }];
    writeFileSync(archivePath, JSON.stringify(planted, null, 2) + "\n");
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    const errors = [];
    const code = runRealContentFixtureBrandingSensor({
      root: dir,
      paths: [rel],
      log: () => {},
      error: (line) => errors.push(line),
    });
    assert.equal(code, 1);
    assert.match(errors.join("\n"), /disallowed sample residue/);
    assert.doesNotMatch(errors.join("\n"), /digest does not match/);

    writeFileSync(archivePath, JSON.stringify(clean, null, 2) + "\n");
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    const logs = [];
    assert.equal(
      runRealContentFixtureBrandingSensor({
        root: dir,
        paths: [rel],
        log: (line) => logs.push(line),
        error: (line) => logs.push(line),
      }),
      0
    );
    assert.match(logs.join("\n"), /PASS/);
  });
});

describe("empty listed inputs fail closed (#2235)", () => {
  it("a zero-length listed file fails with empty-input even after its digest is recorded", () => {
    const { dir, rel, archivePath, manifestRel } = makeDigestTree([
      { company: "Northstar Cognition Labs" },
    ]);
    writeFileSync(archivePath, "");
    const result = sealDigestsAndRun(dir);
    assert.equal(result.code, 1);
    assert.match(result.errors.join("\n"), /empty-input/);
    assert.doesNotMatch(result.errors.join("\n"), /digest does not match/);
    assert.doesNotMatch(result.errors.join("\n"), /has no recorded digest/);
    const findings = findSampleArchiveResidue({ root: dir, paths: [rel] });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].reason, "empty-input");
    assert.match(formatSampleArchiveResidueErrors(findings)[0], /empty-input/);

    const manifestPath = path.join(dir, manifestRel);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.paths = [{ path: rel, allowEmpty: true }];
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    const opted = runSensor(dir);
    assert.equal(opted.code, 1);
    assert.match(opted.errors.join("\n"), /empty-input/);
  });

  it("a whitespace-only listed file fails with empty-input", () => {
    const { dir, rel, archivePath } = makeDigestTree([
      { company: "Cascade Compute" },
    ]);
    writeFileSync(archivePath, " \n\t  \n");
    const result = sealDigestsAndRun(dir);
    assert.equal(result.code, 1);
    assert.match(result.errors.join("\n"), /empty-input/);
    assert.doesNotMatch(result.errors.join("\n"), /malformed/);
    const findings = findSampleArchiveResidue({ root: dir, paths: [rel] });
    assert.equal(findings[0].reason, "empty-input");
  });

  it("a listed JSON empty array fails when allowEmpty is absent", () => {
    const { dir, rel } = makeDigestTree([]);
    const result = sealDigestsAndRun(dir);
    assert.equal(result.code, 1);
    assert.match(result.errors.join("\n"), /empty-input/);
    assert.doesNotMatch(result.errors.join("\n"), /digest does not match/);
    assert.doesNotMatch(result.errors.join("\n"), /has no recorded digest/);
    const findings = findSampleArchiveResidue({ root: dir, paths: [rel] });
    assert.equal(findings[0].reason, "empty-input");
  });

  it("a listed JSON empty object fails when allowEmpty is absent", () => {
    const { dir, rel } = makeDigestTree({});
    const result = sealDigestsAndRun(dir);
    assert.equal(result.code, 1);
    assert.match(result.errors.join("\n"), /empty-input/);
    const findings = findSampleArchiveResidue({ root: dir, paths: [rel] });
    assert.equal(findings[0].reason, "empty-input");
  });

  it("a listed JSON empty or whitespace string fails with empty-input", () => {
    for (const value of ["", "   "]) {
      const { dir, rel, manifestRel } = makeDigestTree(value);
      const result = sealDigestsAndRun(dir);
      assert.equal(result.code, 1, JSON.stringify(value));
      assert.match(result.errors.join("\n"), /empty-input/);
      const findings = findSampleArchiveResidue({ root: dir, paths: [rel] });
      assert.equal(findings[0].reason, "empty-input");

      const manifestPath = path.join(dir, manifestRel);
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.paths = [{ path: rel, allowEmpty: true }];
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
      const opted = runSensor(dir);
      assert.equal(opted.code, 1, JSON.stringify(value));
      assert.match(opted.errors.join("\n"), /empty-input/);
    }
  });

  it("an empty array passes when its manifest entry sets allowEmpty true", () => {
    const { dir, rel, manifestRel } = makeDigestTree([]);
    updateRealContentManifestDigests({ root: dir, log: () => {} });

    const absent = runSensor(dir);
    assert.equal(absent.code, 1);
    assert.match(absent.errors.join("\n"), /empty-input/);

    const manifestPath = path.join(dir, manifestRel);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.equal(manifest.paths[0], rel);
    manifest.paths = [{ path: rel, allowEmpty: true }];
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

    const loaded = loadManifestDocument(dir);
    assert.equal(loaded.error, undefined);
    assert.deepEqual(loaded.manifest.allowEmpty, [rel]);

    const opted = runSensor(dir);
    assert.equal(opted.code, 0, opted.errors.join("\n"));
    assert.match(opted.logs.join("\n"), /PASS/);
    assert.doesNotMatch(opted.logs.join("\n") + opted.errors.join("\n"), /empty-input/);

    const withoutOptIn = findSampleArchiveResidue({ root: dir, paths: [rel] });
    assert.equal(withoutOptIn[0].reason, "empty-input");
    const withOptIn = findSampleArchiveResidue({
      root: dir,
      paths: [rel],
      allowEmpty: [rel],
    });
    assert.deepEqual(withOptIn, []);
  });

  it("an empty object passes when its manifest entry sets allowEmpty true", () => {
    const { dir, rel, manifestRel } = makeDigestTree({});
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    const manifestPath = path.join(dir, manifestRel);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.paths = [{ path: rel, allowEmpty: true }];
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    const opted = runSensor(dir);
    assert.equal(opted.code, 0, opted.errors.join("\n"));
    assert.match(opted.logs.join("\n"), /PASS/);
  });
});
describe("installation archiveKind declaration", () => {
  const sourced = [{ company: "Seed Speaker Co", bio: "A sourced biography from a real event archive." }];

  function declare(dir, manifestRel, kind) {
    const manifestPath = path.join(dir, manifestRel);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (kind === undefined) delete manifest.archiveKind;
    else manifest.archiveKind = kind;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  }

  it("defaults to sample rules and rejects residue when archiveKind is absent", () => {
    const { dir, manifestRel } = makeDigestTree(sourced);
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    declare(dir, manifestRel, undefined);
    const result = runSensor(dir);
    assert.equal(result.code, 1);
    assert.match(result.errors.join("\n"), /sample residue/);
  });

  it("accepts residue strings when the installation declares a sourced-real archive", () => {
    const { dir, manifestRel } = makeDigestTree(sourced);
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    declare(dir, manifestRel, "sourced-real");
    const result = runSensor(dir);
    assert.equal(result.code, 0, result.errors.join("\n"));
    assert.match(result.logs.join("\n"), /declared sourced-real archive/);
  });

  it("keeps the digest lock for a declared sourced-real archive", () => {
    const { dir, manifestRel, archivePath } = makeDigestTree(sourced);
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    declare(dir, manifestRel, "sourced-real");
    writeFileSync(archivePath, JSON.stringify([...sourced, { company: "Changed" }], null, 2) + "\n");
    const result = runSensor(dir);
    assert.equal(result.code, 1);
    assert.match(result.errors.join("\n"), /digest does not match/);
  });

  it("keeps structural checks for a declared sourced-real archive", () => {
    const { dir, manifestRel, archivePath } = makeDigestTree(sourced);
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    declare(dir, manifestRel, "sourced-real");
    rmSync(archivePath);
    const result = runSensor(dir);
    assert.equal(result.code, 1);
  });

  it("fails closed on an unknown archiveKind", () => {
    const { dir, manifestRel } = makeDigestTree(sourced);
    updateRealContentManifestDigests({ root: dir, log: () => {} });
    declare(dir, manifestRel, "sourced");
    const result = runSensor(dir);
    assert.equal(result.code, 1);
    assert.match(result.errors.join("\n"), /malformed/);
  });
});
