/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for prisma/seed.ts production-host guard (#1481).
 *
 * Pure guard assertions — no database required. main() is gated by
 * isDirectRun and does not run on import.
 */

import { describe, expect, it, vi } from "vitest";
import {
  assertNotProductionDatabase,
  isForbiddenProductionHost,
} from "../../prisma/seed";

const PROD_URL =
  "postgresql://u:p@ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech/db";
const NONPROD_URL =
  "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/db";
const DEMO_PROD_URL =
  "postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-2.aws.neon.tech/db";
const HOST_REDIRECT_URL =
  "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech";

describe("prisma/seed.ts prod-host guard (#1481)", () => {
  it("isForbiddenProductionHost refuses the prod host without SEED_FORCE", () => {
    expect(isForbiddenProductionHost(PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(PROD_URL, "")).toBe(true);
    expect(isForbiddenProductionHost(PROD_URL, "0")).toBe(true);
  });

  it("isForbiddenProductionHost allows prod only when SEED_FORCE=1", () => {
    expect(isForbiddenProductionHost(PROD_URL, "1")).toBe(false);
  });

  it("isForbiddenProductionHost allows the proven-safe nonprod host", () => {
    expect(isForbiddenProductionHost(NONPROD_URL, undefined)).toBe(false);
    expect(isForbiddenProductionHost(NONPROD_URL, "1")).toBe(false);
  });

  it("isForbiddenProductionHost refuses demo production without SEED_FORCE", () => {
    expect(isForbiddenProductionHost(DEMO_PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(DEMO_PROD_URL, "1")).toBe(false);
  });

  it("isForbiddenProductionHost refuses the ?host= production redirect without SEED_FORCE", () => {
    expect(isForbiddenProductionHost(HOST_REDIRECT_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(HOST_REDIRECT_URL, "1")).toBe(false);
  });

  it("isForbiddenProductionHost refuses present-but-unparseable DATABASE_URL", () => {
    expect(isForbiddenProductionHost("not-a-url", undefined)).toBe(true);
    expect(isForbiddenProductionHost(undefined, undefined)).toBe(false);
  });

  it("assertNotProductionDatabase exits(1) on demo production", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertNotProductionDatabase(DEMO_PROD_URL, undefined, exitFn);
    expect(exitFn).toHaveBeenCalledWith(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("assertNotProductionDatabase exits(1) on the ?host= redirect", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertNotProductionDatabase(HOST_REDIRECT_URL, undefined, exitFn);
    expect(exitFn).toHaveBeenCalledWith(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("assertNotProductionDatabase does not exit on non-prod host", () => {
    const exitFn = vi.fn();
    assertNotProductionDatabase(NONPROD_URL, undefined, exitFn);
    expect(exitFn).not.toHaveBeenCalled();
  });

  it("assertNotProductionDatabase does not exit when SEED_FORCE=1 on prod", () => {
    const exitFn = vi.fn();
    assertNotProductionDatabase(PROD_URL, "1", exitFn);
    expect(exitFn).not.toHaveBeenCalled();
  });
});
