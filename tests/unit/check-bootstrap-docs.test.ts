/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import {
  findBootstrapDocDrift,
  formatDriftReport,
  isDriftFree,
  parseBootstrapCatalog,
  parseEnvExampleKeys,
} from "../../scripts/check-bootstrap-docs.mjs";

describe("parseBootstrapCatalog", () => {
  it("extracts key and level from CHECKS-shaped object literals", () => {
    const source = `
const CHECKS = [
  { key: 'DATABASE_URL', level: 'required', hint: 'db' },
  { key: 'CLERK_SECRET_KEY', level: 'required-prod', hint: 'clerk' },
  { key: 'ANTHROPIC_API_KEY', level: 'feature', feature: 'AI',
    hint: 'console' },
];
`;
    expect(parseBootstrapCatalog(source)).toEqual([
      { key: "DATABASE_URL", level: "required" },
      { key: "CLERK_SECRET_KEY", level: "required-prod" },
      { key: "ANTHROPIC_API_KEY", level: "feature" },
    ]);
  });

  it("returns empty when the catalog shape is absent", () => {
    expect(parseBootstrapCatalog("const x = 1;")).toEqual([]);
  });
});

describe("parseEnvExampleKeys", () => {
  it("parses assignment keys and ignores values", () => {
    const source = `
DATABASE_URL="postgresql://secret:should-not-matter@host/db"
NEXT_PUBLIC_APP_URL="http://localhost:3111"
`;
    expect(parseEnvExampleKeys(source)).toEqual([
      { key: "DATABASE_URL", unregistered: false },
      { key: "NEXT_PUBLIC_APP_URL", unregistered: false },
    ]);
  });

  it("marks same-line (unregistered) keys", () => {
    const source = `GOOGLE_MAPS_API_KEY=""          # (unregistered)\n`;
    expect(parseEnvExampleKeys(source)).toEqual([
      { key: "GOOGLE_MAPS_API_KEY", unregistered: true },
    ]);
  });

  it("marks keys whose contiguous preceding comment says (unregistered)", () => {
    const source = `
# Environment label. (unregistered)
# Values: development | production
NEXT_PUBLIC_APP_ENV="development"
`;
    expect(parseEnvExampleKeys(source)).toEqual([
      { key: "NEXT_PUBLIC_APP_ENV", unregistered: true },
    ]);
  });

  it("does not leak unregistered from a prior assignment across comments", () => {
    const source = `
RESEND_REPLY_TO=""              # (unregistered) reply-to override
# Support-desk inbound domain.
SUPPORT_INBOUND_DOMAIN=""
`;
    expect(parseEnvExampleKeys(source)).toEqual([
      { key: "RESEND_REPLY_TO", unregistered: true },
      { key: "SUPPORT_INBOUND_DOMAIN", unregistered: false },
    ]);
  });

  it("honors All (unregistered) until the next section divider", () => {
    const source = `
# --- Paid acquisition ---------------------------------------------
# All (unregistered). Safe to leave empty.
META_ACCESS_TOKEN=""
META_AD_ACCOUNT_ID=""
# --- Next feature -------------------------------------------------
BEEHIIV_API_KEY=""
`;
    expect(parseEnvExampleKeys(source)).toEqual([
      { key: "META_ACCESS_TOKEN", unregistered: true },
      { key: "META_AD_ACCOUNT_ID", unregistered: true },
      { key: "BEEHIIV_API_KEY", unregistered: false },
    ]);
  });
});

describe("findBootstrapDocDrift", () => {
  const catalog = [
    { key: "DATABASE_URL", level: "required" },
    { key: "CLERK_SECRET_KEY", level: "required-prod" },
    { key: "ANTHROPIC_API_KEY", level: "feature" },
  ];

  it("is clean when catalog, env.example, and runbook agree", () => {
    const drift = findBootstrapDocDrift({
      catalog,
      envKeys: [
        { key: "DATABASE_URL", unregistered: false },
        { key: "CLERK_SECRET_KEY", unregistered: false },
        { key: "ANTHROPIC_API_KEY", unregistered: false },
        { key: "EXTRA_APP_ONLY", unregistered: true },
      ],
      runbookText:
        "Set CLERK_SECRET_KEY from the production instance. DATABASE_URL is separate.",
    });
    expect(isDriftFree(drift)).toBe(true);
    expect(drift).toEqual({
      missingFromEnvExample: [],
      missingFromCatalog: [],
      missingFromRunbook: [],
    });
  });

  it("detects a catalog key missing from .env.example", () => {
    const drift = findBootstrapDocDrift({
      catalog,
      envKeys: [
        { key: "DATABASE_URL", unregistered: false },
        { key: "CLERK_SECRET_KEY", unregistered: false },
      ],
      runbookText: "CLERK_SECRET_KEY",
    });
    expect(drift.missingFromEnvExample).toEqual(["ANTHROPIC_API_KEY"]);
    expect(isDriftFree(drift)).toBe(false);
  });

  it.each([
    ['# STRIPE_INVOICE_DUE_DATE_HOLDS="false"', true],
    ['STRIPE_INVOICE_DUE_DATE_HOLDS="false"', false],
  ])("requires a parseable assignment for a tracked feature: %s", (source, missing) => {
    const key = "STRIPE_INVOICE_DUE_DATE_HOLDS";
    const drift = findBootstrapDocDrift({
      catalog: [{ key, level: "feature" }],
      envKeys: parseEnvExampleKeys(source),
      runbookText: "",
    });
    expect(drift.missingFromEnvExample).toEqual(missing ? [key] : []);
    expect(isDriftFree(drift)).toBe(!missing);
  });

  it("detects a registered .env.example key missing from the catalog", () => {
    const drift = findBootstrapDocDrift({
      catalog,
      envKeys: [
        { key: "DATABASE_URL", unregistered: false },
        { key: "CLERK_SECRET_KEY", unregistered: false },
        { key: "ANTHROPIC_API_KEY", unregistered: false },
        { key: "BRAND_NEW_SECRET", unregistered: false },
      ],
      runbookText: "CLERK_SECRET_KEY",
    });
    expect(drift.missingFromCatalog).toEqual(["BRAND_NEW_SECRET"]);
    expect(isDriftFree(drift)).toBe(false);
  });

  it("detects a required-prod key missing from the runbook", () => {
    const drift = findBootstrapDocDrift({
      catalog,
      envKeys: [
        { key: "DATABASE_URL", unregistered: false },
        { key: "CLERK_SECRET_KEY", unregistered: false },
        { key: "ANTHROPIC_API_KEY", unregistered: false },
      ],
      runbookText: "No secrets named here.",
    });
    expect(drift.missingFromRunbook).toEqual(["CLERK_SECRET_KEY"]);
    expect(isDriftFree(drift)).toBe(false);
  });

  it("formatDriftReport names keys only (no values)", () => {
    const report = formatDriftReport({
      missingFromEnvExample: ["NEW_CATALOG_KEY"],
      missingFromCatalog: [],
      missingFromRunbook: [],
    });
    expect(report).toContain("NEW_CATALOG_KEY");
    // Never echoes assignment values like KEY=secret — only key names.
    expect(report).not.toMatch(/NEW_CATALOG_KEY\s*=/);
    expect(report).not.toMatch(/sk_live_|sk_test_|whsec_|password|secret_value/i);
  });
});

it('recognizes the exact optional and production-secret catalog levels (#534)', () => {
  expect(parseBootstrapCatalog(`
    { key: 'NEXTAUTH_SECRET', level: 'optional' },
    { key: 'SECRETS_ENCRYPTION_KEY', level: 'required-secrets' },
    { key: 'UNKNOWN_LEVEL_KEY', level: 'arbitrary' },
  `)).toEqual([
    { key: 'NEXTAUTH_SECRET', level: 'optional' },
    { key: 'SECRETS_ENCRYPTION_KEY', level: 'required-secrets' },
  ]);
});
it('still rejects missing production-secret documentation (#534)', () => {
  const input = { catalog: [{ key: 'SECRETS_ENCRYPTION_KEY', level: 'required-secrets' }],
    envKeys: [{ key: 'SECRETS_ENCRYPTION_KEY', unregistered: false }], runbookText: '' };
  expect(findBootstrapDocDrift(input).missingFromRunbook).toEqual(['SECRETS_ENCRYPTION_KEY']);
  expect(isDriftFree(findBootstrapDocDrift({ ...input, runbookText: 'SECRETS_ENCRYPTION_KEY' }))).toBe(true);
});
