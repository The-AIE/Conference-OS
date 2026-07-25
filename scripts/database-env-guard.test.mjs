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
