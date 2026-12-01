/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PROD_ENDPOINT } from "../fixtures/operator-identifiers.mjs";


/**
 * Unit tests for scripts/seed-demo-virtual-replays.ts (issue #915).
 * Pure fixture + guard assertions — no database required.
 */

import { describe, expect, it, vi } from "vitest";
import {
  DEMO_EMAIL_DOMAIN,
  DEMO_RECORDING_URLS,
  DEMO_VIRTUAL_REPLAYS_NAME,
  DEMO_VIRTUAL_REPLAYS_SLUG,
  DEMO_VIRTUAL_SESSIONS,
  PRODUCTION_HOST_MARKER,
  assertNotProductionDatabase,
  assertSeedTargetAllowed,
  isForbiddenProductionHost,
} from "../../scripts/seed-demo-virtual-replays";
import { disposableStampTarget } from "@/lib/disposable-database-stamp";

const PROD_URL = `postgresql://user:pass@${PRODUCTION_HOST_MARKER}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const DEV_URL =
  "postgresql://user:pass@ep-dev-branch-xxxxx.us-east-1.aws.neon.tech/neondb?sslmode=require";

describe("seed-demo-virtual-replays prod-host guard (B-5)", () => {
  it("uses the same production host marker as seed-demo", () => {
    expect(PRODUCTION_HOST_MARKER).toBe(`${PROD_ENDPOINT}`);
  });

  it("refuses the prod host without SEED_FORCE", () => {
    expect(isForbiddenProductionHost(PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(PROD_URL, "0")).toBe(true);
  });

  it("allows prod only when SEED_FORCE=1", () => {
    expect(isForbiddenProductionHost(PROD_URL, "1")).toBe(false);
  });

  // #45: this seeder now uses the same strict guard as seed-demo. An unlisted
  // host is no longer proven disposable just because it is not on the
  // protected list; it needs a disposable stamp (or SEED_FORCE=1).
  it("refuses an unlisted host that is not proven disposable", () => {
    expect(isForbiddenProductionHost(DEV_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(DEV_URL, "1")).toBe(false);
  });

  it("refuses a URL it cannot parse instead of allowing it", () => {
    expect(isForbiddenProductionHost("not a url", undefined)).toBe(true);
  });

  it("allows localhost", () => {
    expect(
      isForbiddenProductionHost("postgresql://postgres@localhost:5432/cos", undefined)
    ).toBe(false);
  });

  it("seeds an unlisted host only when it carries a matching disposable stamp", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const stamp = (target: string | null) => ({
      disposableDatabaseStamp: {
        findUnique: async () => (target === null ? null : { target }),
      },
    });

    const refused = vi.fn();
    await assertSeedTargetAllowed(stamp(null), DEV_URL, undefined, refused);
    expect(refused).toHaveBeenCalledWith(1);

    const allowed = vi.fn();
    await assertSeedTargetAllowed(
      stamp(disposableStampTarget(DEV_URL)),
      DEV_URL,
      undefined,
      allowed
    );
    expect(allowed).not.toHaveBeenCalled();
    err.mockRestore();
    log.mockRestore();
  });

  it("assertNotProductionDatabase exits(1) on prod host", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertNotProductionDatabase(PROD_URL, undefined, exitFn);
    expect(exitFn).toHaveBeenCalledWith(1);
    err.mockRestore();
  });
});

describe("seed-demo-virtual-replays fixtures (#915)", () => {
  it("uses a clearly demo-named slug distinct from ai-space-jam", () => {
    expect(DEMO_VIRTUAL_REPLAYS_SLUG).toBe(
      "conferenceos-demo-virtual-replays"
    );
    expect(DEMO_VIRTUAL_REPLAYS_SLUG).not.toContain("space-jam");
    expect(DEMO_VIRTUAL_REPLAYS_NAME.toLowerCase()).toContain("demo");
    expect(DEMO_VIRTUAL_REPLAYS_NAME.toLowerCase()).toContain("virtual");
  });

  it("seeds at least 3 sessions with real public YouTube recording URLs", () => {
    expect(DEMO_VIRTUAL_SESSIONS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_RECORDING_URLS.length).toBeGreaterThanOrEqual(3);

    for (const url of DEMO_RECORDING_URLS) {
      expect(url.startsWith("https://www.youtube.com/watch?v=")).toBe(true);
      expect(url).not.toContain("example.com");
      expect(url).not.toContain("placeholder");
    }

    for (const session of DEMO_VIRTUAL_SESSIONS) {
      expect(session.recordingUrl.startsWith("https://")).toBe(true);
      expect(session.recordingUrl).toMatch(/youtube\.com|youtu\.be/);
      expect(session.youtubeVideoId.length).toBeGreaterThan(0);
      expect(session.slug.startsWith("conferenceos-demo-virtual-replays")).toBe(
        true
      );
    }
  });

  it("uses @example.com for support domain", () => {
    expect(DEMO_EMAIL_DOMAIN).toBe("example.com");
  });
});
