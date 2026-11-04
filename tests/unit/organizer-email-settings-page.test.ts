/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  event: vi.fn(),
  integration: vi.fn(),
  configured: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAdminOrDemoEvent: mocks.access }));
vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.event },
    eventIntegration: { findUnique: mocks.integration },
    venue: { findMany: async () => [] },
    slackIntegration: { findUnique: async () => null },
    discordIntegration: { findUnique: async () => null },
    eventTestimonial: { findMany: async () => [] },
    embedConfig: { findMany: async () => [] },
  },
}));
vi.mock("@/lib/resend", () => ({ isResendConfigured: mocks.configured }));
vi.mock("@/lib/integrations/slack", () => ({
  toSlackSettingsDto: () => ({ enabled: false, triggers: [] }),
}));
vi.mock("@/lib/integrations/discord", () => ({
  toDiscordSettingsDto: () => ({ enabled: false, triggers: [] }),
}));
vi.mock("@/lib/embed-config", () => ({
  toEmbedConfigDto: (value: unknown) => value,
}));
vi.mock("@/lib/legal-documents-db", () => ({
  listLegalDocumentsForAdmin: async () => [],
}));
vi.mock("@/lib/legal-documents", () => ({
  toLegalDocumentStateInputs: () => [],
  evaluateRequiredLegalDocumentsReadiness: () => ({
    done: true,
    description: "",
  }),
}));
vi.mock("@/lib/seed-provenance", () => ({
  findSeededRowsForEvent: async () => [],
}));
vi.mock(
  "@/app/(admin)/organizer/events/[slug]/settings/settings-client",
  () => ({ default: () => null }),
);

import SettingsPage from "@/app/(admin)/organizer/events/[slug]/settings/page";

describe("email notification recipient privacy in the settings page", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.event.mockResolvedValue({
      id: "event-1",
      slug: "test-event",
      attendeeOrganizations: [],
      pageSections: [],
    });
    mocks.configured.mockReturnValue(true);
    mocks.integration.mockResolvedValue({
      enabled: true,
      config: {
        recipients: ["private-team@example.com"],
        registrations: true,
        cfp: false,
        registrationsSince: "2026-11-01T00:00:00.000Z",
        cfpSince: null,
      },
    });
  });

  it("never queries or serializes recipient settings for a demo visitor", async () => {
    mocks.access.mockResolvedValue({ mode: "demo", readOnly: true });
    const page = await SettingsPage({
      params: Promise.resolve({ slug: "test-event" }),
    });
    expect(mocks.integration).not.toHaveBeenCalled();
    expect(mocks.configured).not.toHaveBeenCalled();
    expect(page.props.emailNotificationSettings.recipients).toEqual([]);
    expect(page.props.emailNotificationsReadOnly).toBe(true);
    expect(JSON.stringify(page.props)).not.toContain(
      "private-team@example.com",
    );
  });

  it("loads only the requested event integration for administrators", async () => {
    mocks.access.mockResolvedValue({ mode: "admin", readOnly: false });
    const page = await SettingsPage({
      params: Promise.resolve({ slug: "test-event" }),
    });
    expect(mocks.integration).toHaveBeenCalledWith({
      where: {
        eventId_integrationId: {
          eventId: "event-1",
          integrationId: "organizer-email-notifications",
        },
      },
      select: { config: true, enabled: true },
    });
    expect(page.props.emailNotificationSettings.recipients).toEqual([
      "private-team@example.com",
    ]);
    expect(page.props.emailNotificationsConfigured).toBe(true);
    expect(page.props.emailNotificationsReadOnly).toBe(false);
  });

  it("shows externally disabled integrations as off while retaining recipient addresses", async () => {
    mocks.access.mockResolvedValue({ mode: "admin", readOnly: false });
    const integration = await mocks.integration();
    mocks.integration.mockResolvedValue({ ...integration, enabled: false });
    const page = await SettingsPage({ params: Promise.resolve({ slug: "test-event" }) });
    expect(page.props.emailNotificationSettings).toEqual({
      recipients: ["private-team@example.com"],
      registrations: false,
      cfp: false,
      registrationsSince: null,
      cfpSince: null,
    });
  });
});
