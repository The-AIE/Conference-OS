/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { functions } from "../../src/inngest/functions";

describe("Inngest function registry (#2004)", () => {
  it("does not register meetup-daily-sync; Vercel cron GET /api/meetup/sync is the only scheduler", () => {
    // Duplicate of vercel.json cron `{ "path": "/api/meetup/sync", "schedule": "0 13 * * *" }`.
    // Do not re-add meetupDailySync — the iCal upsert is idempotent but the feed was fetched twice.
    const ids = functions.map((fn) => fn.opts.id);
    expect(ids).not.toContain("meetup-daily-sync");
  });
});
