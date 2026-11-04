/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ResendModule from '@/lib/resend';
import {
  nextOrganizerEmailSettings,
  organizerEmailSettingsInputSchema,
  parseOrganizerEmailSettings,
} from "@/lib/organizer-notifications/settings";

const mocks = vi.hoisted(() => ({
  integration: vi.fn(),
  events: vi.fn(),
  query: vi.fn(),
  create: vi.fn(),
  read: vi.fn(),
  update: vi.fn(),
  registration: vi.fn(),
  cfp: vi.fn(),
  webinar: vi.fn(),
  send: vi.fn(),
  configured: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    eventIntegration: { findUnique: mocks.integration, findMany: mocks.events },
    domainEvent: {
      createMany: mocks.create,
      findUnique: mocks.read,
      update: mocks.update,
    },
    registration: { findFirst: mocks.registration },
    cfpSubmission: { findFirst: mocks.cfp },
    virtualRegistration: { findFirst: mocks.webinar },
    $queryRaw: mocks.query,
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/resend", async (importOriginal) => ({
  ...(await importOriginal<typeof ResendModule>()),
  sendEmail: mocks.send,
  isResendConfigured: mocks.configured,
}));
import {
  buildOrganizerNotificationEmail,
  deliverOrganizerNotification,
  listOrganizerNotificationEvents,
  notificationMarkerId,
  queueOrganizerNotifications,
} from "@/lib/organizer-notifications/delivery";

const now = new Date("2026-11-01T12:00:00.000Z");
const since = "2026-11-01T10:00:00.000Z";
const settings = {
  recipients: ["one@example.com", "two@example.com"],
  registrations: true,
  cfp: true,
  registrationsSince: since,
  cfpSince: since,
};
const event = {
  id: "event-1",
  slug: "example-event",
  name: "Example Event",
  demoMode: false,
};
const integration = { enabled: true, config: settings, event };
const candidate = {
  id: "record-1",
  firstName: "Ada",
  lastName: "Example",
  detail: "General admission",
};
const payload = {
  kind: "registration",
  sourceId: candidate.id,
  recipient: settings.recipients[0],
  enabledSince: since,
  ...buildOrganizerNotificationEmail(event, "registration", candidate),
  attempts: 0,
  nextAttemptAt: now.toISOString(),
};
const pending = {
  id: "delivery-1",
  eventId: event.id,
  name: "organizer.email.pending",
  dispatchedAt: null,
  payload,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.integration.mockResolvedValue(integration);
  mocks.events.mockResolvedValue([{ eventId: event.id }]);
  mocks.query.mockResolvedValue([]);
  mocks.create.mockImplementation(async ({ data }) => ({ count: data.length }));
  mocks.transaction.mockImplementation(async (fn) =>
    fn({ domainEvent: { createMany: mocks.create } }),
  );
  mocks.read.mockResolvedValue(pending);
  mocks.update.mockResolvedValue({});
  mocks.registration.mockResolvedValue({ id: candidate.id });
  mocks.cfp.mockResolvedValue({ id: candidate.id });
  mocks.webinar.mockResolvedValue({ id: candidate.id });
  mocks.send.mockResolvedValue({ success: true });
  mocks.configured.mockReturnValue(true);
});

describe("organizer notification settings", () => {
  it("normalizes and deduplicates recipients", () => {
    expect(
      organizerEmailSettingsInputSchema.parse({
        recipients: [" ONE@example.com ", "one@example.com"],
        registrations: true,
        cfp: false,
      }).recipients,
    ).toEqual(["one@example.com"]);
  });
  it.each([
    [],
    ["bad"],
    ["one@example.com\r\nBcc: victim@example.com"],
    Array.from({ length: 11 }, (_, i) => `${i}@example.com`),
  ])("rejects invalid enabled recipient lists %j", (recipients) => {
    expect(
      organizerEmailSettingsInputSchema.safeParse({
        recipients,
        registrations: true,
        cfp: false,
      }).success,
    ).toBe(false);
  });
  it("fails closed on invalid stored data", () => {
    expect(
      parseOrganizerEmailSettings({ ...settings, recipients: ["bad"] })
        .registrations,
    ).toBe(false);
    expect(parseOrganizerEmailSettings(null).recipients).toEqual([]);
  });
  it("preserves activation boundaries when editing recipients", () => {
    expect(
      nextOrganizerEmailSettings(
        settings,
        { recipients: ["new@example.com"], registrations: true, cfp: true },
        now,
      ),
    ).toMatchObject({ registrationsSince: since, cfpSince: since });
  });
  it("starts each newly enabled type now and resets a disabled type", () => {
    expect(
      nextOrganizerEmailSettings(
        { ...settings, cfp: false, cfpSince: null },
        { recipients: settings.recipients, registrations: false, cfp: true },
        now,
      ),
    ).toMatchObject({ registrationsSince: null, cfpSince: now.toISOString() });
  });
});

describe("durable notification discovery", () => {
  it("excludes demo events and queries only enabled integrations", async () => {
    expect(await listOrganizerNotificationEvents()).toEqual([event.id]);
    expect(mocks.events.mock.calls[0][0].where).toMatchObject({
      enabled: true,
      event: { demoMode: false },
    });
  });
  it("atomically writes a source marker and separate private emails for each recipient", async () => {
    mocks.query.mockResolvedValueOnce([candidate]);
    expect(await queueOrganizerNotifications(event.id, now)).toBe(2);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    const marker = mocks.create.mock.calls[0][0].data[0];
    const deliveries = mocks.create.mock.calls[1][0].data;
    expect(marker).toMatchObject({
      id: notificationMarkerId("registration", candidate.id),
      dispatchedAt: now,
    });
    expect(
      deliveries.map(
        (row: { payload: { recipient: string } }) => row.payload.recipient,
      ),
    ).toEqual(settings.recipients);
    expect(deliveries[0].payload.text).toContain("Name: Ada Example");
    expect(deliveries[0].payload.text).not.toContain("two@example.com");
    expect(deliveries[0].id).not.toBe(deliveries[1].id);
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("does not recreate deliveries when the source marker already exists", async () => {
    mocks.query.mockResolvedValueOnce([candidate]);
    mocks.create.mockResolvedValueOnce({ count: 0 });
    expect(await queueOrganizerNotifications(event.id, now)).toBe(0);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it.each([
    { ...integration, enabled: false },
    { ...integration, event: { ...event, demoMode: true } },
  ])("does not queue disabled/demo events", async (value) => {
    mocks.integration.mockResolvedValue(value);
    expect(await queueOrganizerNotifications(event.id, now)).toBe(0);
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("renders untrusted names and titles as escaped text", () => {
    const result = buildOrganizerNotificationEmail(event, "cfp", {
      ...candidate,
      detail: "<script>alert(1)</script>",
    });
    expect(result.html).not.toContain("<script>");
    expect(result.text).toContain("<script>alert(1)</script>");
    expect(result.text).toContain("/organizer/events/example-event/cfp");
  });
});

describe("delivery and retry", () => {
  it("sends one recipient, then persists completion; completed deliveries never resend", async () => {
    expect(await deliverOrganizerNotification(pending.id, now)).toBe("sent");
    expect(mocks.send).toHaveBeenCalledWith({
      to: payload.recipient,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
      idempotencyKey: pending.id,
    });
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: pending.id },
      data: { dispatchedAt: now },
    });
    mocks.read.mockResolvedValue({ ...pending, dispatchedAt: now });
    expect(await deliverOrganizerNotification(pending.id, now)).toBe("skipped");
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it("retains a failed message and retries with the same key and frozen body", async () => {
    mocks.send.mockResolvedValueOnce({ success: false });
    expect(await deliverOrganizerNotification(pending.id, now)).toBe("failed");
    const retry = mocks.update.mock.calls[0][0].data.payload;
    expect(retry).toMatchObject({
      attempts: 1,
      subject: payload.subject,
      nextAttemptAt: "2026-11-01T12:01:00.000Z",
    });
    mocks.read.mockResolvedValue({ ...pending, payload: retry });
    expect(await deliverOrganizerNotification(pending.id, now)).toBe("skipped");
    expect(
      await deliverOrganizerNotification(
        pending.id,
        new Date("2026-11-01T12:01:00.000Z"),
      ),
    ).toBe("sent");
    expect(
      mocks.send.mock.calls.map(([input]) => input.idempotencyKey),
    ).toEqual([pending.id, pending.id]);
  });
  it.each([
    { ...integration, enabled: false },
    {
      ...integration,
      config: { ...settings, recipients: ["two@example.com"] },
    },
    {
      ...integration,
      config: { ...settings, registrationsSince: now.toISOString() },
    },
    { ...integration, event: { ...event, demoMode: true } },
  ])(
    "suppresses queued sends after settings or demo status changes",
    async (value) => {
      mocks.integration.mockResolvedValue(value);
      expect(await deliverOrganizerNotification(pending.id, now)).toBe(
        "skipped",
      );
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.update.mock.calls[0][0].data.dispatchedAt).toEqual(now);
    },
  );
  it("does not send for cancelled or deleted registrations", async () => {
    mocks.registration.mockResolvedValue(null);
    expect(await deliverOrganizerNotification(pending.id, now)).toBe("skipped");
    expect(mocks.registration.mock.calls[0][0].where).toMatchObject({
      eventId: event.id,
      status: { in: ["CONFIRMED", "GROUP_RESERVED", "CHECKED_IN"] },
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("keeps pending messages if email is unconfigured", async () => {
    mocks.configured.mockReturnValue(false);
    expect(await deliverOrganizerNotification(pending.id, now)).toBe("skipped");
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
