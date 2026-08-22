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
  extractDatabaseConnectionTargets,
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

const EMPTY_AUTHORITY_PROD_FINGERPRINTS = [
  "ep-noisy-wildflower-amb4t05z",
  "ep-misty-poetry-awxezivj",
  "ep-divine-mud-aub01pjx",
];
const EMPTY_AUTHORITY_SAFE =
  "postgresql://u:p@/db?host=ep-little-sound-avxpucoh.us-east-2.aws.neon.tech";
const PERCENT_ENCODED_SAFE =
  "postgresql://u:p@ep%2Dlittle%2Dsound%2Davxpucoh-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require";
const TRAILING_DOT_SAFE =
  "postgresql://u:p@ep-little-sound-avxpucoh.us-east-2.aws.neon.tech./db?host=ep-little-sound-avxpucoh.us-east-2.aws.neon.tech";
const IPV6_LOOPBACK_QUERY = "postgresql://u:p@[::1]:5432/db?host=::1";
const IPV6_LOOPBACK_AUTHORITY = "postgresql://u:p@[::1]:5432/db";
const OPTIONS_PROJECT_BYPASS =
  "postgresql:///neondb?host=ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech&options=project%3Dep-divine-mud-aub01pjx&sslmode=require";
const HOSTADDR_OVERRIDE_SAFE_AUTHORITY =
  "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/db?hostaddr=203.0.113.42&sslmode=disable";
const PERCENT_ENCODED_DISAGREE =
  "postgresql://u:p@ep%2Dlittle%2Dsound%2Davxpucoh-pooler.us-east-2.aws.neon.tech/db?host=ep-noisy-wildflower-amb4t05z.us-east-1.aws.neon.tech";

describe("database-env-guard fail-closed (#1470 round 3)", () => {
  it("refuses empty-authority userinfo ?host= production (WHATWG/pg parse divergence) (#1470 round 3)", () => {
    for (const fingerprint of EMPTY_AUTHORITY_PROD_FINGERPRINTS) {
      const url = `postgresql://u:p@/db?host=${fingerprint}.us-east-1.aws.neon.tech`;
      assert.equal(isProductionDatabaseHost(url), true);
      assert.match(
        validateNonProductionDatabaseIsolation(url, { vercelEnv: "preview" }) ??
          "",
        /Production Neon host/,
      );
    }
  });

  it("empty-authority ?host= at the documented proven-safe host is allowed (#1470 round 3)", () => {
    assert.equal(isProductionDatabaseHost(EMPTY_AUTHORITY_SAFE), false);
    assert.equal(
      validateNonProductionDatabaseIsolation(EMPTY_AUTHORITY_SAFE, {
        vercelEnv: "preview",
      }),
      null,
    );
  });

  it("unparseable DATABASE_URL still returns null / false (historical contract) (#1470 round 3)", () => {
    assert.equal(extractDatabaseConnectionTargets(""), null);
    assert.equal(extractDatabaseConnectionTargets("not a url at all"), null);
    assert.equal(extractDatabaseHostname(""), null);
    assert.equal(extractDatabaseHostname("not a url at all"), null);
    // Absent stays not-production. Present-but-unparseable is refused
    // (#1484) — parser-null is not "safe".
    assert.equal(isProductionDatabaseHost(""), false);
    assert.equal(isProductionDatabaseHost("not a url at all"), true);
  });

  it("refuses a present-but-unparseable DATABASE_URL (fail closed, #1484)", () => {
    assert.equal(isProductionDatabaseHost("not a url at all"), true);
    assert.equal(isProductionDatabaseHost("not-a-url"), true);
    assert.equal(isProductionDatabaseHost(undefined), false);
    assert.equal(isProductionDatabaseHost(""), false);
    // Whitespace-only is present-but-unparseable: fail closed (#1492).
    assert.equal(isProductionDatabaseHost("   "), true);
    assert.equal(isProductionDatabaseHost("\t"), true);
    assert.equal(isProductionDatabaseHost("\n"), true);
    assert.match(
      validateNonProductionDatabaseIsolation("not a url at all", {
        vercelEnv: "preview",
      }) ?? "",
      /Production Neon host/,
    );
    assert.equal(
      validateNonProductionDatabaseIsolation("", { vercelEnv: "preview" }),
      null,
    );
    assert.equal(
      validateNonProductionDatabaseIsolation(undefined, {
        vercelEnv: "preview",
      }),
      null,
    );
    // Isolation keeps its own trim early-return so whitespace does not
    // red-light preview/dev builds (#1492).
    assert.equal(
      validateNonProductionDatabaseIsolation("   ", { vercelEnv: "preview" }),
      null,
    );
  });

  it("allows percent-encoded equivalent of the proven-safe host (#1470 round 3)", () => {
    assert.equal(isProductionDatabaseHost(PERCENT_ENCODED_SAFE), false);
    assert.equal(
      validateNonProductionDatabaseIsolation(PERCENT_ENCODED_SAFE, {
        vercelEnv: "preview",
      }),
      null,
    );
  });

  it("allows trailing-dot equivalent of the proven-safe host (#1470 round 3)", () => {
    assert.equal(isProductionDatabaseHost(TRAILING_DOT_SAFE), false);
  });

  it("allows IPv6 loopback with or without brackets (#1470 round 3)", () => {
    assert.equal(isProductionDatabaseHost(IPV6_LOOPBACK_QUERY), false);
    assert.equal(isProductionDatabaseHost(IPV6_LOOPBACK_AUTHORITY), false);
    assert.equal(isProductionDatabaseHost(LOCAL), false);
  });

  it("still refuses genuinely different authority and driver hosts (#1470 round 3)", () => {
    assert.equal(isProductionDatabaseHost(DISAGREE_UNKNOWN), true);
    assert.equal(isProductionDatabaseHost(PERCENT_ENCODED_DISAGREE), true);
  });

  it("refuses options=project= production selector (#1470 round 3)", () => {
    assert.equal(isProductionDatabaseHost(OPTIONS_PROJECT_BYPASS), true);
    const targets = extractDatabaseConnectionTargets(OPTIONS_PROJECT_BYPASS);
    assert.deepEqual(targets?.neonEndpoints, ["ep-divine-mud-aub01pjx"]);
  });

  it("relaxed mode refuses an unknown hostaddr (#1470 round 3)", () => {
    assert.equal(
      isProductionDatabaseHost(HOSTADDR_OVERRIDE_SAFE_AUTHORITY),
      true,
    );
    assert.equal(
      isProductionDatabaseHost(HOSTADDR_OVERRIDE_SAFE_AUTHORITY, {
        requireProvenSafe: false,
      }),
      true,
    );
    assert.match(
      validateNonProductionDatabaseIsolation(HOSTADDR_OVERRIDE_SAFE_AUTHORITY, {
        vercelEnv: "preview",
      }) ?? "",
      /Production Neon host/,
    );
  });

  it("relaxed mode still allows an ephemeral preview endpoint with no hostaddr (#1470 round 3)", () => {
    assert.equal(
      isProductionDatabaseHost(PREVIEW_BRANCH, { requireProvenSafe: false }),
      false,
    );
    assert.equal(
      validateNonProductionDatabaseIsolation(PREVIEW_BRANCH, {
        vercelEnv: "preview",
      }),
      null,
    );
  });
});

const BARE_SAFE_ID = "ep-little-sound-avxpucoh";
const FULLWIDTH_BARE_SAFE_ID = "ｅｐ－ｌｉｔｔｌｅ－ｓｏｕｎｄ－ａｖｘｐｕｃｏｈ";
const BARE_SAFE_AUTHORITY = `postgresql://u:p@${BARE_SAFE_ID}/app`;
const UNKNOWN_BARE_AUTHORITY =
  "postgresql://u:p@ep-totally-unknown-xx0000/app";
const SELECTOR_SAFE_ON_NONPROD_FQDN = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=endpoint%3D${BARE_SAFE_ID}`;
const SELECTOR_SAFE_ON_LOCALHOST = `postgresql://u:p@localhost/db?options=endpoint%3D${BARE_SAFE_ID}`;
const SELECTOR_SAFE_ON_PROJECT = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=project%3D${BARE_SAFE_ID}`;
const SELECTOR_HOMOGLYPH_ON_NONPROD_FQDN = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=endpoint%3D${FULLWIDTH_BARE_SAFE_ID}`;
const ASCII_PROD_HOST =
  "ep-noisy-wildflower-amb4t05z.us-east-1.aws.neon.tech";
const FULLWIDTH_PROD_HOST =
  "ｅｐ－ｎｏｉｓｙ－ｗｉｌｄｆｌｏｗｅｒ－ａｍｂ４ｔ０５ｚ.us-east-1.aws.neon.tech";
const ASCII_PROD_URL = `postgresql://u:p@${ASCII_PROD_HOST}/db`;
const FULLWIDTH_PROD_URL = `postgresql://u:p@${FULLWIDTH_PROD_HOST}/db`;
const FULLWIDTH_NONPROD_URL =
  "postgresql://u:p@ｅｐ－ｌｉｔｔｌｅ－ｓｏｕｎｄ－ａｖｘｐｕｃｏｈ-pooler.us-east-1.aws.neon.tech/db?sslmode=require";
const FULLWIDTH_DOT_SAFE_HOST =
  "ep-little-sound-avxpucoh-pooler．us-east-1．aws．neon．tech";
const FULLWIDTH_DOT_SAFE_URL = `postgresql://u:p@${FULLWIDTH_DOT_SAFE_HOST}/db`;

describe("database-env-guard selector provenance and IDNA (#1483)", () => {
  it("refuses a bare single-label DNS authority equal to a safe fingerprint", () => {
    assert.equal(isProductionDatabaseHost(BARE_SAFE_AUTHORITY), true);
    assert.equal(isProductionDatabaseHost(UNKNOWN_BARE_AUTHORITY), true);
  });

  it("still recognises a Neon selector value as proven-safe", () => {
    assert.equal(isProductionDatabaseHost(SELECTOR_SAFE_ON_NONPROD_FQDN), false);
    assert.equal(isProductionDatabaseHost(SELECTOR_SAFE_ON_LOCALHOST), false);
    assert.equal(isProductionDatabaseHost(SELECTOR_SAFE_ON_PROJECT), false);
    const targets = extractDatabaseConnectionTargets(
      SELECTOR_SAFE_ON_NONPROD_FQDN,
    );
    assert.deepEqual(targets?.neonEndpoints, [BARE_SAFE_ID]);
    const homoglyphTargets = extractDatabaseConnectionTargets(
      SELECTOR_HOMOGLYPH_ON_NONPROD_FQDN,
    );
    assert.deepEqual(homoglyphTargets?.neonEndpoints, [FULLWIDTH_BARE_SAFE_ID]);
    assert.equal(
      isProductionDatabaseHost(SELECTOR_HOMOGLYPH_ON_NONPROD_FQDN),
      true,
    );
  });

  it("treats a full-width production homoglyph as production in both modes", () => {
    assert.notEqual(FULLWIDTH_PROD_HOST, ASCII_PROD_HOST);
    assert.equal(isProductionDatabaseHost(ASCII_PROD_URL), true);
    assert.equal(
      isProductionDatabaseHost(ASCII_PROD_URL, { requireProvenSafe: false }),
      true,
    );
    assert.equal(isProductionDatabaseHost(FULLWIDTH_PROD_URL), true);
    assert.equal(
      isProductionDatabaseHost(FULLWIDTH_PROD_URL, { requireProvenSafe: false }),
      true,
    );
    assert.match(
      validateNonProductionDatabaseIsolation(FULLWIDTH_PROD_URL, {
        vercelEnv: "preview",
      }) ?? "",
      /Production Neon host/,
    );
  });

  it("still allows documented neon.tech nonprod FQDNs, loopback, and IDNA nonprod", () => {
    assert.equal(isProductionDatabaseHost(LOCAL), false);
    assert.equal(isProductionDatabaseHost(LOOPBACK), false);
    assert.equal(isProductionDatabaseHost(NONPROD), false);
    assert.equal(isProductionDatabaseHost(FULLWIDTH_NONPROD_URL), true);
    assert.equal(
      isProductionDatabaseHost(FULLWIDTH_NONPROD_URL, {
        requireProvenSafe: false,
      }),
      false,
    );
  });

  it("refuses a full-width-dot form of a documented-safe FQDN in strict mode (#1483)", () => {
    assert.equal(FULLWIDTH_DOT_SAFE_HOST.includes("."), false);
    assert.equal(isProductionDatabaseHost(FULLWIDTH_DOT_SAFE_URL), true);
    assert.equal(
      isProductionDatabaseHost(FULLWIDTH_DOT_SAFE_URL, {
        requireProvenSafe: false,
      }),
      false,
    );
  });
});
