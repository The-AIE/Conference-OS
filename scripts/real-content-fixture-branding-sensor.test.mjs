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

import { listRealContentSourcePaths } from "./lib/seed-fixture-guards.mjs";
import {
  carriesFixtureBranding,
  collectJsonStrings,
  findFixtureBrandingInRealContent,
  formatFixtureBrandingErrors,
  runRealContentFixtureBrandingSensor,
} from "./real-content-fixture-branding-sensor.mjs";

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
