/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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

it("registers the unpaid ticket hold sweep exactly once (#524)", () => {
  expect(functions.filter(fn => fn.opts.id === "expired-ticket-holds")).toHaveLength(1);
});

it("registers the speaker invitation reminder cron once (#817)", () => {
  const matches = functions.filter((fn) => fn.opts.id === "speaker-invitation-reminders");
  expect(matches).toHaveLength(1);
  expect(matches[0]?.opts).toMatchObject({
    id: "speaker-invitation-reminders",
    triggers: [{ cron: "0 * * * *" }],
    concurrency: { limit: 1 },
    retries: 2,
  });
});
