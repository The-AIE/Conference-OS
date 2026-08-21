#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PRODUCTION_DATABASE_HOST_MARKER,
  assertBuildDatabaseIsolation,
  extractDatabaseHostname,
  isProductionDatabaseHost,
  validateNonProductionDatabaseIsolation,
} from "./database-env-guard.mjs";

const PROD = `postgresql://u:p@${PRODUCTION_DATABASE_HOST_MARKER}-pooler.us-east-1.aws.neon.tech/db?sslmode=require`;
const NONPROD =
  "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech/db?sslmode=require";

describe("database-env-guard (#229)", () => {
  it("exports the documented Production host marker", () => {
    assert.equal(PRODUCTION_DATABASE_HOST_MARKER, "ep-noisy-wildflower-amb4t05z");
  });

  it("detects Production hosts", () => {
    assert.equal(isProductionDatabaseHost(PROD), true);
    assert.equal(isProductionDatabaseHost(NONPROD), false);
  });

  it("allows Production host on production builds", () => {
    assert.equal(
      validateNonProductionDatabaseIsolation(PROD, { vercelEnv: "production" }),
      null,
    );
  });

  it("rejects Production host on preview builds", () => {
    const err = validateNonProductionDatabaseIsolation(PROD, {
      vercelEnv: "preview",
    });
    assert.match(err ?? "", /Production Neon host/);
  });

  it("assertBuildDatabaseIsolation throws for preview + prod", () => {
    assert.throws(
      () => assertBuildDatabaseIsolation(PROD, "preview", {}),
      /Production Neon host/,
    );
  });

  it("assertBuildDatabaseIsolation allows nonprod preview", () => {
    assert.doesNotThrow(() =>
      assertBuildDatabaseIsolation(NONPROD, "preview", {}),
    );
  });
});

const ISSUE_BYPASS =
  "postgresql://u:p@safe.example/db?host=ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech";
const LOCALHOST_HOST_BYPASS = `postgresql://u:p@localhost/db?host=${PRODUCTION_DATABASE_HOST_MARKER}-pooler.us-east-1.aws.neon.tech`;
const HOSTADDR_BYPASS = "postgresql://u:p@safe.example/db?hostaddr=203.0.113.10";
const OPTIONS_ENDPOINT_BYPASS =
  "postgresql://u:p@safe.example/db?options=endpoint%3Dep-noisy-wildflower-amb4t05z";
const UNKNOWN_HOST =
  "postgresql://u:p@ep-brand-new-unlisted-zzzzzzzz.us-east-1.aws.neon.tech/db?sslmode=require";
const DEMO_PROD =
  "postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-1.aws.neon.tech/db?sslmode=require";
const DISAGREE_UNKNOWN =
  "postgresql://u:p@safe.example/db?host=other.example";
const LOCAL = "postgresql://u:p@localhost:5432/conference_os";
const LOOPBACK = "postgresql://u:p@127.0.0.1:5432/conference_os";

describe("database-env-guard fail-closed (#1470)", () => {
  it("refuses the issue ?host= production bypass", () => {
    assert.equal(isProductionDatabaseHost(ISSUE_BYPASS), true);
    assert.equal(
      extractDatabaseHostname(ISSUE_BYPASS),
      "ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech",
    );
  });

  it("refuses localhost authority with ?host= production", () => {
    assert.equal(isProductionDatabaseHost(LOCALHOST_HOST_BYPASS), true);
  });

  it("refuses hostaddr= pointing at a non-loopback IP", () => {
    assert.equal(isProductionDatabaseHost(HOSTADDR_BYPASS), true);
  });

  it("refuses options=endpoint= production selector", () => {
    assert.equal(isProductionDatabaseHost(OPTIONS_ENDPOINT_BYPASS), true);
  });

  it("refuses when URL-authority host and driver host disagree", () => {
    assert.equal(isProductionDatabaseHost(DISAGREE_UNKNOWN), true);
  });

  it("refuses an unrecognized Neon host (fail closed)", () => {
    assert.equal(isProductionDatabaseHost(UNKNOWN_HOST), true);
  });

  it("refuses demo production even though pinBranch is null", () => {
    assert.equal(isProductionDatabaseHost(DEMO_PROD), true);
  });

  it("still allows loopback and documented nonprod", () => {
    assert.equal(isProductionDatabaseHost(LOCAL), false);
    assert.equal(isProductionDatabaseHost(LOOPBACK), false);
    assert.equal(isProductionDatabaseHost(NONPROD), false);
  });

  it("preview isolation refuses the ?host= bypass", () => {
    const err = validateNonProductionDatabaseIsolation(ISSUE_BYPASS, {
      vercelEnv: "preview",
    });
    assert.match(err ?? "", /Production Neon host/);
  });
});

const PREVIEW_BRANCH =
  "postgresql://u:p@ep-pr-fix-1470-ephemeral.us-east-1.aws.neon.tech/neondb?sslmode=require";

describe("database-env-guard build-isolation mode (#1470 round 2)", () => {
  it("isProductionDatabaseHost is true in strict mode for a preview/<branch>-style endpoint that is not ep-little-sound-avxpucoh", () => {
    assert.equal(PREVIEW_BRANCH.includes("ep-little-sound-avxpucoh"), false);
    assert.equal(isProductionDatabaseHost(PREVIEW_BRANCH), true);
    assert.equal(
      isProductionDatabaseHost(PREVIEW_BRANCH, { requireProvenSafe: true }),
      true,
    );
  });

  it("isProductionDatabaseHost is false in build-isolation mode for that same preview-branch endpoint", () => {
    assert.equal(
      isProductionDatabaseHost(PREVIEW_BRANCH, { requireProvenSafe: false }),
      false,
    );
  });

  it("allows a legitimate Neon preview-branch endpoint on the build-isolation path", () => {
    assert.equal(
      validateNonProductionDatabaseIsolation(PREVIEW_BRANCH, {
        vercelEnv: "preview",
      }),
      null,
    );
    assert.doesNotThrow(() =>
      assertBuildDatabaseIsolation(PREVIEW_BRANCH, "preview", {}),
    );
  });
});
