/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { DEV_ENDPOINT } from "../fixtures/operator-identifiers.mjs";
import { PROD_ENDPOINT } from "../fixtures/operator-identifiers.mjs";


import { describe, expect, it } from "vitest";
import {
  assertAiSpaceJamSeedTarget,
  validateAiSpaceJamSeedTarget,
} from "../../scripts/seed-ai-space-jam";

const PRODUCTION_URL =
  `postgresql://user:pass@${PROD_ENDPOINT}-pooler.c-5.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const SHARED_PREVIEW_URL =
  `postgresql://user:pass@${DEV_ENDPOINT}-pooler.c-11.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const DEMO_HOST_MARKER = "ep-dedicated-demo-example";
const DEMO_URL =
  `postgresql://user:pass@${DEMO_HOST_MARKER}-pooler.c-12.us-east-1.aws.neon.tech/neondb?sslmode=require`;

describe("AI Space Jam seed target guard (#1061)", () => {
  it("accepts only the database host matching the documented demo marker", () => {
    expect(validateAiSpaceJamSeedTarget(DEMO_URL, DEMO_HOST_MARKER)).toBeNull();
    expect(() =>
      assertAiSpaceJamSeedTarget(DEMO_URL, DEMO_HOST_MARKER),
    ).not.toThrow();
  });

  it("refuses the Production Neon host without an escape hatch", () => {
    expect(
      validateAiSpaceJamSeedTarget(
        PRODUCTION_URL,
        `${PROD_ENDPOINT}`,
      ),
    ).toContain("refuses protected Production database host");
    expect(() =>
      assertAiSpaceJamSeedTarget(
        PRODUCTION_URL,
        `${PROD_ENDPOINT}`,
      ),
    ).toThrow("seed target refused");
  });

  it("refuses the shared Preview database when the demo marker differs", () => {
    expect(
      validateAiSpaceJamSeedTarget(SHARED_PREVIEW_URL, DEMO_HOST_MARKER),
    ).toContain("is not the pooled dedicated demo endpoint");
  });

  it("refuses a direct Neon endpoint even when its fingerprint matches", () => {
    const directUrl = DEMO_URL.replace(
      `${DEMO_HOST_MARKER}-pooler`,
      DEMO_HOST_MARKER,
    );
    expect(validateAiSpaceJamSeedTarget(directUrl, DEMO_HOST_MARKER)).toContain(
      "is not the pooled dedicated demo endpoint",
    );
  });

  it("fails closed when the marker is missing or not a fingerprint", () => {
    expect(validateAiSpaceJamSeedTarget(DEMO_URL, undefined)).toContain(
      "DEMO_DATABASE_HOST_MARKER is not set",
    );
    expect(
      validateAiSpaceJamSeedTarget(DEMO_URL, "postgresql://not-a-marker"),
    ).toContain("must be an endpoint fingerprint");
  });

  it("fails before connecting for missing or malformed DATABASE_URL", () => {
    expect(validateAiSpaceJamSeedTarget(undefined, DEMO_HOST_MARKER)).toBe(
      "DATABASE_URL is not set",
    );
    expect(validateAiSpaceJamSeedTarget("not-a-url", DEMO_HOST_MARKER)).toBe(
      "DATABASE_URL is not a valid URL",
    );
  });
});
