/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for scripts/backfill-site-integration-settings.ts (#1481).
 *
 * Pure guard assertions — no database required.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma-factory", () => ({
  createPrismaClient: vi.fn(() => {
    throw new Error(
      "backfill-site-integration-settings tests must not open Prisma",
    );
  }),
}));

import {
  assertNotProductionDatabase,
  isForbiddenProductionHost,
  PRODUCTION_HOST_MARKER,
} from "../../scripts/backfill-site-integration-settings";

const PROD_URL = `postgresql://u:p@${PRODUCTION_HOST_MARKER}-pooler.us-east-2.aws.neon.tech/db`;
const NONPROD_URL =
  "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/db";
const DEMO_PROD_URL =
  "postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-2.aws.neon.tech/db";
const HOST_REDIRECT_URL =
  "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech";

describe("backfill-site-integration-settings prod-host guard (#1481)", () => {
  it("uses the same production host marker as seed guards", () => {
    expect(PRODUCTION_HOST_MARKER).toBe("ep-noisy-wildflower-amb4t05z");
  });

  it("refuses production host without BACKFILL_FORCE", () => {
    expect(isForbiddenProductionHost(PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(PROD_URL, "1")).toBe(false);
    expect(isForbiddenProductionHost(NONPROD_URL, undefined)).toBe(false);
  });

  it("refuses demo production without BACKFILL_FORCE", () => {
    expect(isForbiddenProductionHost(DEMO_PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(DEMO_PROD_URL, "1")).toBe(false);
  });

  it("refuses the ?host= production redirect without BACKFILL_FORCE", () => {
    expect(isForbiddenProductionHost(HOST_REDIRECT_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(HOST_REDIRECT_URL, "1")).toBe(false);
  });

  it("refuses present-but-unparseable DATABASE_URL without BACKFILL_FORCE", () => {
    expect(isForbiddenProductionHost("not-a-url", undefined)).toBe(true);
    expect(isForbiddenProductionHost(undefined, undefined)).toBe(false);
  });

  it("assertNotProductionDatabase exits(1) on whitespace-only DATABASE_URL (#1492)", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const ok = assertNotProductionDatabase("   ", undefined, exitFn);
    expect(ok).toBe(false);
    expect(exitFn).toHaveBeenCalledWith(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
