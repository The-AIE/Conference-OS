/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { sponsorDeliverablesSelect } from "@/lib/sponsor-deliverables-read";
import DeliverablesPanel from "../../src/app/(public)/sponsor/[eventSponsorId]/deliverables-panel";

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/auth", () => ({ requireAdminOrDemoEvent: vi.fn() }));

describe("sponsor package deadlines", () => {
  it("requires both a deal link and a matching organizer subject within the event", () => {
    for (const [eventId, id] of [["east", "one"], ["west", "two"]]) {
      const query = sponsorDeliverablesSelect({ id, eventId, sponsorId: "same-company" });
      expect(query.where).toEqual({
        eventId, eventSponsorId: id,
        OR: [
          { subjectKindKey: "event_sponsor", subjectId: id },
          { subjectKind: "EVENT_SPONSOR", subjectId: id, OR: expect.any(Array) },
        ],
      });
      expect(query.select).toEqual({ id: true, name: true, dueAt: true, status: true });
    }
  });

  it("uses event time on both sides of the DST change and preserves the organizer's status", () => {
    const html = renderToStaticMarkup(createElement(DeliverablesPanel, {
      timeZone: "America/New_York",
      items: [
        { id: "1", name: "Artwork", dueAt: new Date("2027-03-14T06:30:00Z"), status: "OVERDUE" },
        { id: "2", name: "Demo", dueAt: new Date("2027-03-14T07:30:00Z"), status: "WAIVED" },
        { id: "3", name: "Contact", dueAt: null, status: "PENDING" },
        { id: "4", name: "Slides", dueAt: null, status: "RECEIVED" },
      ],
    }));
    expect(html).toMatch(/1:30\sAM EST/);
    expect(html).toMatch(/3:30\sAM EDT/);
    expect(html).toContain("Overdue");
    expect(html).toContain("Waived");
    expect(html).toContain("Received");
    expect(html).toContain("Pending");
    expect(html.match(/No deadline set/g)).toHaveLength(2);
    expect(html.match(/<time /g)).toHaveLength(2);
  });

  it("shows an empty state without inventing a deadline", () => {
    const html = renderToStaticMarkup(createElement(DeliverablesPanel, { items: [], timeZone: "UTC" }));
    expect(html).toContain("hasn’t added any items");
    expect(html).not.toContain("<time");
  });
});
