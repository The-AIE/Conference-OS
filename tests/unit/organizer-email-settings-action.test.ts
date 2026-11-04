/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  event: vi.fn(),
  findIntegration: vi.fn(),
  upsert: vi.fn(),
  revalidate: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/db", () => ({ prisma: { event: { findUnique: mocks.event } } }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: mocks.logError }),
}));
vi.mock("@/lib/prisma-retry", () => ({
  withSerializableRetry: async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      eventIntegration: {
        findUnique: mocks.findIntegration,
        upsert: mocks.upsert,
      },
    }),
}));

import { saveOrganizerEmailSettings } from "@/app/(admin)/organizer/events/[slug]/settings/actions/email-notifications";

const validInput = {
  recipients: ["organizer@example.com"],
  registrations: true,
  cfp: true,
};

describe("saveOrganizerEmailSettings", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.event.mockResolvedValue({ id: "event-1", slug: "test-event" });
    mocks.findIntegration.mockResolvedValue(null);
    mocks.upsert.mockResolvedValue({});
  });

  it("rejects unauthorized callers before reading event or recipient settings", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("redirect"));
    expect(await saveOrganizerEmailSettings("test-event", validInput)).toEqual({
      success: false,
      error: "Unauthorized",
    });
    expect(mocks.event).not.toHaveBeenCalled();
    expect(mocks.findIntegration).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it.each([
    { ...validInput, recipients: ["invalid"] },
    { ...validInput, recipients: [] },
    {
      ...validInput,
      recipients: Array.from(
        { length: 11 },
        (_, i) => `person${i}@example.com`,
      ),
    },
    { ...validInput, registrations: "true" },
    { ...validInput, registrationsSince: "2000-01-01T00:00:00.000Z" },
  ])("rejects invalid input without writing", async (input) => {
    expect(await saveOrganizerEmailSettings("test-event", input)).toMatchObject(
      { success: false },
    );
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("scopes settings to the server-resolved event and saves normalized recipients", async () => {
    const result = await saveOrganizerEmailSettings("test-event", {
      ...validInput,
      recipients: [" organizer@EXAMPLE.com ", "organizer@example.com"],
    });
    expect(result).toMatchObject({
      success: true,
      settings: {
        recipients: ["organizer@example.com"],
        registrations: true,
        cfp: true,
      },
    });
    expect(mocks.event).toHaveBeenCalledWith({
      where: { slug: "test-event" },
      select: { id: true, slug: true },
    });
    const write = mocks.upsert.mock.calls[0][0];
    expect(write.where).toEqual({
      eventId_integrationId: {
        eventId: "event-1",
        integrationId: "organizer-email-notifications",
      },
    });
    expect(write.create).toMatchObject({
      eventId: "event-1",
      enabled: true,
      config: { recipients: ["organizer@example.com"] },
    });
    expect(write.create.config.registrationsSince).toMatch(/^\d{4}-/);
    expect(write.update).toEqual({
      enabled: true,
      config: write.create.config,
    });
    expect(mocks.revalidate).toHaveBeenCalledWith(
      "/organizer/events/test-event/settings",
    );
  });

  it("preserves the activation time when changing recipients for an enabled trigger", async () => {
    const since = "2026-11-01T12:00:00.000Z";
    mocks.findIntegration.mockResolvedValue({
      enabled: true,
      config: { ...validInput, registrationsSince: since, cfpSince: since },
    });
    const result = await saveOrganizerEmailSettings("test-event", {
      ...validInput,
      recipients: ["new@example.com"],
    });
    expect(result).toMatchObject({
      success: true,
      settings: { registrationsSince: since, cfpSince: since },
    });
  });

  it("allows disabling both triggers without a recipient and persists disabled state", async () => {
    const result = await saveOrganizerEmailSettings("test-event", {
      recipients: [],
      registrations: false,
      cfp: false,
    });
    expect(result).toMatchObject({ success: true });
    expect(mocks.upsert.mock.calls[0][0].update).toMatchObject({
      enabled: false,
      config: { registrations: false, cfp: false },
    });
  });

  it("rejects missing events and hides database error details", async () => {
    mocks.event.mockResolvedValueOnce(null);
    expect(await saveOrganizerEmailSettings("missing", validInput)).toEqual({
      success: false,
      error: "Event not found",
    });
    mocks.upsert.mockRejectedValueOnce(new Error("private database detail"));
    expect(await saveOrganizerEmailSettings("test-event", validInput)).toEqual({
      success: false,
      error: "Failed to save email notification settings",
    });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});
