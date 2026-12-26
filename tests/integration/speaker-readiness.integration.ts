/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/speaker-public-share-kit", () => ({ resolvePublicSpeakerShareKitHref: async () => null }));

import { loadSpeakerPortalTalks } from "@/lib/speaker-portal";
import runner from "@/lib/reports/definitions/speaker-readiness.runner";

describeWithPostgres("Speaker readiness parity (#863)", getDb => {
  it("counts only the current presenter's session deck and keeps no-shows report-only", async () => {
    const db = getDb().client;
    state.client = db;
    const start = new Date("2030-04-17T15:00:00Z");
    const end = new Date("2030-04-17T16:00:00Z");
    const actor = { id: randomUUID(), email: "ada@example.com", verifiedEmails: ["ada@example.com"] };
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Speaker proof", startDate: start, endDate: end,
    } });
    const slides = "https://example.com/current.pdf";
    const sample = "https://example.com/sample.pdf";
    const cases = [
      { title: "Presenter match", linked: actor.id, deck: slides, sample: null, done: true },
      { title: "Same name replacement", linked: randomUUID(), deck: slides, sample: null, done: false },
      { title: "Past deck only", linked: actor.id, deck: null, sample, done: false },
      { title: "Neither", linked: actor.id, deck: null, sample: null, done: false },
      { title: "No-show", linked: actor.id, deck: slides, sample: null, done: true, absent: true },
    ];
    for (const row of cases) {
      const session = await db.session.create({ data: {
        eventId: event.id, title: row.title, startTime: start, endTime: end, speakerName: "Ada Lovelace",
        speakerClerkUserId: row.linked, slidesUrl: row.deck,
      } });
      await db.cfpSubmission.create({ data: {
        eventId: event.id, firstName: "Ada", lastName: "Lovelace", email: actor.email,
        clerkUserId: actor.id, sessionId: session.id, talkTitle: row.title, talkAbstract: "Proof",
        talkFormat: "SESSION", talkLevel: "ALL_LEVELS", status: row.absent ? "NO_SHOW" : "CONFIRMED",
        bio: "Mathematician", photoUrl: "https://example.com/ada.jpg", slidesUrl: row.sample, avNeeds: "HDMI",
      } });
    }
    const portal = await loadSpeakerPortalTalks(actor);
    const report = await runner({ eventId: event.id, timezone: "UTC", filters: {} });
    expect(report.rows).toHaveLength(cases.length);
    for (const row of cases) {
      const talk = portal.find(item => item.talkTitle === row.title);
      if (row.absent) expect(talk).toBeUndefined();
      else expect.soft(talk?.checklist.items.find(item => item.id === "upload_slides")?.done, row.title).toBe(row.done);
      expect.soft(report.rows.find(item => item.talkTitle === row.title), row.title).toMatchObject({
        slides: row.done ? "Yes" : "Missing",
        ready: row.done && !row.absent ? "Yes" : "No",
      });
    }
  });
}, { runChild: createSetsidPostgresRunner() });
