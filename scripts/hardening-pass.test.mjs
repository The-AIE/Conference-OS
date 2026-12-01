/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PROD_ENDPOINT } from "../tests/fixtures/operator-identifiers.mjs";
import "../tests/fixtures/operator-identifiers.mjs";


import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  assertBuildHardeningPass,
  evaluateBuildHardeningChecks,
  buildHardeningReport,
} from "./hardening-pass.mjs";

function validKeyB64() {
  return randomBytes(32).toString("base64");
}

describe("hardening-pass.mjs build registry (#667)", () => {
  it("registers the three deploy gates by id", () => {
    const checks = evaluateBuildHardeningChecks({
      VERCEL_ENV: "preview",
      DATABASE_URL:
        "postgresql://u:p@ep-other-host.example.com/db?sslmode=require",
    });
    const ids = checks.map((c) => c.id);
    assert.deepEqual(ids, [
      "database-env-isolation",
      "production-database-binding",
      "secrets-encryption-key",
      "clerk-production-keys",
    ]);
  });

  it("fails closed when preview uses production neon host", () => {
    const checks = evaluateBuildHardeningChecks({
      VERCEL_ENV: "preview",
      DATABASE_URL:
        `postgresql://u:p@${PROD_ENDPOINT}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`,
    });
    const isolation = checks.find((c) => c.id === "database-env-isolation");
    assert.equal(isolation.status, "fail");
    assert.equal(buildHardeningReport(checks).hasFailures, true);
  });

  it("production missing encryption key throws via assert", () => {
    assert.throws(
      () =>
        assertBuildHardeningPass(
          {
            VERCEL_ENV: "production",
            NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_x",
            CLERK_SECRET_KEY: "sk_live_x",
          },
          { warn: () => {}, log: () => {} },
        ),
      /secrets-encryption-key|SECRETS_ENCRYPTION_KEY/,
    );
  });

  it("production with valid key + live clerk passes", () => {
    const report = assertBuildHardeningPass(
      {
        VERCEL_ENV: "production",
        SECRETS_ENCRYPTION_KEY: validKeyB64(),
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_x",
        CLERK_SECRET_KEY: "sk_live_x",
        DATABASE_URL:
          `postgresql://u:p@${PROD_ENDPOINT}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`,
        EXPECTED_DATABASE_HOST: `${PROD_ENDPOINT}`,
      },
      { warn: () => {}, log: () => {} },
    );
    assert.equal(report.hasFailures, false);
  });

  it("self-hosted empty env does not throw", () => {
    const report = assertBuildHardeningPass(
      {},
      { warn: () => {}, log: () => {} },
    );
    assert.equal(report.hasFailures, false);
  });
});


it('build hardening fails production with an obsolete missing-key override (#534)', () => {
  const env = { NODE_ENV: 'production', ALLOW_MISSING_SECRETS_ENCRYPTION_KEY: '1' };
  assert.equal(evaluateBuildHardeningChecks(env).find(c => c.id === 'secrets-encryption-key').status, 'fail');
  assert.throws(() => assertBuildHardeningPass(env, { warn: () => {}, log: () => {} }), /SECRETS_ENCRYPTION_KEY/);
});
