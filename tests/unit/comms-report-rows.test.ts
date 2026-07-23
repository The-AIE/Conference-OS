/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  aggregateChannelBounces,
  aggregateRecipientOutcomes,
  buildBroadcastPerformanceRows,
  buildOptInHealthRows,
  buildOptInPeople,
  formatPct,
  type BroadcastRollup,
  type OptInPerson,
  type RecipientOutcome,
} from "@/lib/reports/comms-report-rows";
import { summarizeReportRows } from "@/lib/reports/summary";

const identityDt = (date: Date | null | undefined) =>
  date ? date.toISOString() : "";

function broadcast(
  overrides: Partial<BroadcastRollup> & { id: string }
): BroadcastRollup {
  return {
    channel: "EMAIL",
    subject: "Hello",
    audienceLabel: "All confirmed",
    recipientCount: 10,
    emailSent: 0,
    smsSent: 0,
    failedCount: 0,
    status: "SENT",
    sentAt: new Date("2026-07-01T12:00:00.000Z"),
    createdAt: new Date("2026-07-01T11:00:00.000Z"),
    ...overrides,
  };
}

describe("formatPct", () => {
  it("returns em dash when denominator is zero", () => {
    expect(formatPct(1, 0)).toBe("—");
  });

  it("rounds to whole percent", () => {
    expect(formatPct(1, 3)).toBe("33%");
    expect(formatPct(2, 4)).toBe("50%");
  });
});

describe("aggregateRecipientOutcomes", () => {
  it("splits success, bounce, open, click, and opt-out by channel", () => {
    const recipients: RecipientOutcome[] = [
      { broadcastId: "b1", channel: "EMAIL", status: "DELIVERED", error: null },
      { broadcastId: "b1", channel: "EMAIL", status: "OPENED", error: null },
      { broadcastId: "b1", channel: "EMAIL", status: "CLICKED", error: null },
      { broadcastId: "b1", channel: "EMAIL", status: "BOUNCED", error: null },
      {
        broadcastId: "b1",
        channel: "SMS",
        status: "FAILED",
        error: "User replied STOP",
      },
      { broadcastId: "b1", channel: "SMS", status: "SENT", error: null },
      { broadcastId: "other", channel: "EMAIL", status: "SENT", error: null },
    ];

    const map = aggregateRecipientOutcomes(["b1"], recipients);
    const agg = map.get("b1")!;
    expect(agg.hasRows).toBe(true);
    expect(agg.emailSent).toBe(3); // DELIVERED + OPENED + CLICKED
    expect(agg.emailOpened).toBe(2); // OPENED + CLICKED
    expect(agg.emailClicked).toBe(1);
    expect(agg.emailBounced).toBe(1);
    expect(agg.emailFailed).toBe(1);
    expect(agg.smsSent).toBe(1);
    expect(agg.smsFailed).toBe(1);
    expect(agg.optOutAttributed).toBe(1);
  });
});

describe("buildBroadcastPerformanceRows", () => {
  it("returns empty for no broadcasts (honest empty state)", () => {
    expect(buildBroadcastPerformanceRows([], [], identityDt)).toEqual([]);
  });

  it("uses recipient aggregates when rows exist", () => {
    const rows = buildBroadcastPerformanceRows(
      [
        broadcast({
          id: "b1",
          subject: "Schedule change",
          recipientCount: 4,
          emailSent: 99,
          failedCount: 99,
        }),
      ],
      [
        {
          broadcastId: "b1",
          channel: "EMAIL",
          status: "DELIVERED",
          error: null,
        },
        {
          broadcastId: "b1",
          channel: "EMAIL",
          status: "OPENED",
          error: null,
        },
        {
          broadcastId: "b1",
          channel: "EMAIL",
          status: "BOUNCED",
          error: null,
        },
        {
          broadcastId: "b1",
          channel: "EMAIL",
          status: "FAILED",
          error: "mailbox full",
        },
      ],
      identityDt
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].emailSent).toBe(2);
    expect(rows[0].emailOpened).toBe(1);
    expect(rows[0].emailBounced).toBe(1);
    expect(rows[0].emailFailed).toBe(2);
    expect(rows[0].failedTotal).toBe(2);
    expect(rows[0].openRate).toBe("50%");
    expect(rows[0].subject).toBe("Schedule change");
    // Rollup fields ignored when recipient rows present.
    expect(rows[0].emailSent).not.toBe(99);
  });

  it("falls back to Broadcast rollup when no recipient rows", () => {
    const rows = buildBroadcastPerformanceRows(
      [
        broadcast({
          id: "b2",
          channel: "EMAIL",
          subject: null,
          emailSent: 8,
          failedCount: 2,
          recipientCount: 10,
        }),
      ],
      [],
      identityDt
    );

    expect(rows[0].emailSent).toBe(8);
    expect(rows[0].emailFailed).toBe(2);
    expect(rows[0].smsSent).toBe(0);
    expect(rows[0].subject).toBe("(no subject)");
    expect(rows[0].emailOpened).toBe(0);
    expect(rows[0].optOutAttributed).toBe(0);
  });

  it("labels SMS-only broadcasts without subject", () => {
    const rows = buildBroadcastPerformanceRows(
      [
        broadcast({
          id: "b3",
          channel: "SMS",
          subject: null,
          smsSent: 5,
          failedCount: 1,
        }),
      ],
      [],
      identityDt
    );
    expect(rows[0].subject).toBe("(SMS broadcast)");
    expect(rows[0].smsFailed).toBe(1);
    expect(rows[0].emailFailed).toBe(0);
  });
});

describe("buildOptInPeople + buildOptInHealthRows", () => {
  const hasPhone = (phone: string | null) =>
    Boolean(phone && phone.replace(/\D/g, "").length >= 10);

  it("dedupes registrations by email and unions phone/consent", () => {
    const people = buildOptInPeople(
      [
        {
          email: "A@Example.com",
          phone: null,
          smsConsent: false,
        },
        {
          email: "a@example.com",
          phone: "+15551234567",
          smsConsent: true,
        },
      ],
      hasPhone
    );
    expect(people.size).toBe(1);
    const person = people.get("a@example.com")!;
    expect(person.hasPhone).toBe(true);
    expect(person.smsConsent).toBe(true);
  });

  it("returns empty when no people (honest empty state)", () => {
    expect(
      buildOptInHealthRows({
        people: new Map(),
        prefs: [],
        bounceStats: {
          email: { bounced: 0, attempted: 0 },
          sms: { bounced: 0, attempted: 0 },
        },
      })
    ).toEqual([]);
  });

  it("aggregates channel × category with defaults, opt-outs, and bounce rate", () => {
    const people = new Map<string, OptInPerson>([
      [
        "alice@example.com",
        { email: "alice@example.com", hasPhone: true, smsConsent: true },
      ],
      [
        "bob@example.com",
        { email: "bob@example.com", hasPhone: false, smsConsent: false },
      ],
      [
        "cara@example.com",
        { email: "cara@example.com", hasPhone: true, smsConsent: true },
      ],
    ]);

    const rows = buildOptInHealthRows({
      people,
      prefs: [
        {
          email: "alice@example.com",
          channel: "sms",
          category: "event_updates",
          optedIn: false,
        },
        {
          email: "cara@example.com",
          channel: "email",
          category: "marketing",
          optedIn: false,
        },
      ],
      bounceStats: {
        email: { bounced: 1, attempted: 10 },
        sms: { bounced: 2, attempted: 4 },
      },
      channelFilter: undefined,
      categoryFilter: "event_updates",
    });

    // 2 channels × 1 category
    expect(rows).toHaveLength(2);

    const email = rows.find((r) => r.__rowId === "email:event_updates")!;
    const sms = rows.find((r) => r.__rowId === "sms:event_updates")!;

    expect(email.attendees).toBe(3);
    expect(email.withContact).toBe(3); // email path always present
    expect(email.reachable).toBe(3); // event_updates defaults in
    expect(email.optedOut).toBe(0);
    expect(email.bounceRate).toBe("10%");
    expect(email.optInRate).toBe("100%");

    expect(sms.withContact).toBe(2); // alice + cara
    expect(sms.missingContact).toBe(1); // bob
    expect(sms.reachable).toBe(1); // cara only (alice STOP'd)
    expect(sms.optedOut).toBe(1);
    expect(sms.optInRate).toBe("33%");
    expect(sms.optOutRate).toBe("33%");
    expect(sms.bounceRate).toBe("50%");
    expect(sms.explicitPrefs).toBe(1);
    expect(sms.defaulting).toBe(1); // cara has no sms/event_updates row
  });

  it("keeps transactional reachable even when opted out", () => {
    const people = new Map<string, OptInPerson>([
      [
        "x@example.com",
        { email: "x@example.com", hasPhone: true, smsConsent: true },
      ],
    ]);
    const rows = buildOptInHealthRows({
      people,
      prefs: [
        {
          email: "x@example.com",
          channel: "email",
          category: "transactional",
          optedIn: false,
        },
      ],
      bounceStats: {
        email: { bounced: 0, attempted: 0 },
        sms: { bounced: 0, attempted: 0 },
      },
      channelFilter: "email",
      categoryFilter: "transactional",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].reachable).toBe(1);
    expect(rows[0].optedOut).toBe(0);
  });
});

describe("aggregateChannelBounces", () => {
  it("ignores pending and non email/sms channels", () => {
    const stats = aggregateChannelBounces([
      { channel: "EMAIL", status: "PENDING" },
      { channel: "EMAIL", status: "BOUNCED" },
      { channel: "EMAIL", status: "DELIVERED" },
      { channel: "SMS", status: "FAILED" },
      { channel: "BOTH", status: "BOUNCED" },
    ]);
    expect(stats.email).toEqual({ bounced: 1, attempted: 2 });
    expect(stats.sms).toEqual({ bounced: 0, attempted: 1 });
  });
});

describe("comms report summaries", () => {
  it("summarizes broadcast-performance totals", () => {
    expect(
      summarizeReportRows("broadcast-performance", [
        {
          __rowId: "1",
          emailSent: 10,
          smsSent: 2,
          failedTotal: 1,
          emailOpened: 4,
          emailClicked: 1,
        },
        {
          __rowId: "2",
          emailSent: 5,
          smsSent: 0,
          failedTotal: 0,
          emailOpened: 1,
          emailClicked: 0,
        },
      ])
    ).toEqual([
      { label: "Broadcasts", value: 2 },
      { label: "Email delivered", value: 15 },
      { label: "SMS delivered", value: 2 },
      { label: "Failed total", value: 1 },
      { label: "Opens (tracked)", value: 5 },
      { label: "Clicks (tracked)", value: 1 },
    ]);
  });

  it("summarizes opt-in-health with SMS event-updates focus", () => {
    expect(
      summarizeReportRows("opt-in-health", [
        {
          __rowId: "email:event_updates",
          channel: "Email",
          category: "Event updates",
          attendees: 100,
          reachable: 90,
          optInRate: "90%",
        },
        {
          __rowId: "sms:event_updates",
          channel: "SMS / text",
          category: "Event updates",
          attendees: 100,
          reachable: 12,
          optInRate: "12%",
        },
      ])
    ).toEqual([
      { label: "Channel × category cells", value: 2 },
      { label: "Attendees (unique)", value: 100 },
      { label: "SMS event-updates reachable", value: 12 },
      { label: "SMS event-updates opt-in rate", value: "12%" },
    ]);
  });
});
