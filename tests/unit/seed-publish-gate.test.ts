/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1425 publish gate on updateEventDetails.
 *
 * Proves (not merely asserts):
 *   (a) a PUBLISHED transition with a seeded child row and no override
 *       resolves to a `needs_seeded_confirmation` return value (NOT a
 *       thrown error — Next.js redacts thrown Server Action error messages
 *       to a generic string in production, so a blocked-publish decision
 *       must be a value the client can act on there) — event.update is
 *       not called;
 *   (b) the same transition succeeds when publishWithSeededRows is
 *       strictly true;
 *   (c) a PUBLISHED transition with zero seeded rows succeeds without
 *       an override;
 *   (d) if the seeded-row query throws, publish is refused by a THROWN
 *       error (fail closed) even when an override is passed — this is an
 *       unexpected failure, not a normal decision, so redaction in
 *       production is an acceptable UX cost as long as it still blocks
 *       the write, which it does regardless of what the client can read
 *       from the message.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  eventUpdate: vi.fn(),
  sessionFindMany: vi.fn(),
  sessionSpeakerFindMany: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  sponsorFindMany: vi.fn(),
  faqItemFindMany: vi.fn(),
  cfpUpdateMany: vi.fn(),
  sessionDeleteMany: vi.fn(),
  auditLogCreate: vi.fn(),
  // Deliberately DISTINCT from the tx-scoped mocks above, so a test can
  // prove the publish gate reads through `tx` and never through the
  // top-level `prisma` client (a regression to a pre-transaction check —
  // exactly the TOCTOU shape #1425 review found and this file's
  // "reads through tx, not root" test below pins).
  rootSessionFindMany: vi.fn(),
}));

const mockTx = {
  event: { update: mocks.eventUpdate, findUnique: mocks.eventFindUnique },
  cfpSubmission: { updateMany: mocks.cfpUpdateMany },
  session: { deleteMany: mocks.sessionDeleteMany, findMany: mocks.sessionFindMany },
  sessionSpeaker: { findMany: mocks.sessionSpeakerFindMany },
  ticketType: { findMany: mocks.ticketTypeFindMany },
  sponsor: { findMany: mocks.sponsorFindMany },
  faqItem: { findMany: mocks.faqItemFindMany },
  auditLog: { create: mocks.auditLogCreate },
};

vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    session: { findMany: mocks.rootSessionFindMany },
    sessionSpeaker: { findMany: mocks.sessionSpeakerFindMany },
    ticketType: { findMany: mocks.ticketTypeFindMany },
    sponsor: { findMany: mocks.sponsorFindMany },
    faqItem: { findMany: mocks.faqItemFindMany },
    $transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx),
  },
}));
vi.mock("@/lib/integrations/slack", () => ({
  normalizeSlackWebhookUrl: vi.fn(),
  sendSlackMessage: vi.fn(),
  SLACK_TRIGGERS: [],
  toSlackSettingsDto: vi.fn(),
}));
vi.mock("@/lib/integrations/discord", () => ({
  normalizeDiscordWebhookUrl: vi.fn(),
  sendDiscordMessage: vi.fn(),
  DISCORD_TRIGGERS: [],
  toDiscordSettingsDto: vi.fn(),
}));
vi.mock("@/lib/integrations/slack-notifications", () => ({
  reachedTicketMilestones: vi.fn(() => []),
}));

import { updateEventDetails } from "@/app/(admin)/organizer/events/[slug]/settings/actions";
import { SEEDED_PUBLISH_CHECK_FAILED_PREFIX } from "@/lib/seed-provenance";

const BATCH = "seed-demo:20260819T170532Z:a3f9c1d2";

const originalStart = new Date("2027-04-08T12:00:00.000Z");
const originalEnd = new Date("2027-04-09T20:00:00.000Z");

const publishPayload = {
  name: "Cosmic",
  slug: "cosmic-2027",
  description: null as string | null,
  startDate: originalStart,
  endDate: originalEnd,
  status: "PUBLISHED" as const,
  eventFormat: "IN_PERSON" as const,
  eventType: "CONFERENCE" as const,
  timezone: "America/New_York",
  bannerUrl: null as string | null,
  websiteUrl: null as string | null,
  xHandle: null as string | null,
  linkedinUrl: null as string | null,
  hashtag: null as string | null,
};

function mockExisting(status: "DRAFT" | "PUBLISHED" = "DRAFT") {
  mocks.eventFindUnique.mockImplementation(async (args: { select?: { seedBatch?: boolean } }) => {
    if (args?.select?.seedBatch) {
      return {
        id: "event-1",
        slug: "cosmic-2027",
        name: "Cosmic",
        seedBatch: null,
      };
    }
    return {
      id: "event-1",
      slug: "cosmic-2027",
      status,
      startDate: originalStart,
      endDate: originalEnd,
      _count: { sessions: 0 },
    };
  });
}

function mockNoSeededChildren() {
  mocks.sessionFindMany.mockResolvedValue([]);
  mocks.sessionSpeakerFindMany.mockResolvedValue([]);
  mocks.ticketTypeFindMany.mockResolvedValue([]);
  mocks.sponsorFindMany.mockResolvedValue([]);
  mocks.faqItemFindMany.mockResolvedValue([]);
  // The gate must never consult this one — see "reads through tx, not root".
  mocks.rootSessionFindMany.mockResolvedValue([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue("admin-1");
  mocks.eventUpdate.mockImplementation(({ data }) =>
    Promise.resolve({
      id: "event-1",
      slug: data.slug ?? "cosmic-2027",
      name: data.name ?? "Cosmic",
      startDate: data.startDate,
      endDate: data.endDate,
      status: data.status,
    })
  );
  mocks.cfpUpdateMany.mockResolvedValue({ count: 0 });
  mocks.sessionDeleteMany.mockResolvedValue({ count: 0 });
  mocks.auditLogCreate.mockResolvedValue({ id: "audit-1" });
  mockNoSeededChildren();
});

describe("updateEventDetails publish gate (#1425)", () => {
  it("returns needs_seeded_confirmation (not a thrown error) when a seeded row exists and no override is passed", async () => {
    mockExisting("DRAFT");
    mocks.sessionFindMany.mockResolvedValue([
      { id: "ses_1", title: "Opening Keynote", seedBatch: BATCH },
    ]);

    const result = await updateEventDetails("event-1", publishPayload);
    if (result.status !== "needs_seeded_confirmation") {
      throw new Error(`expected needs_seeded_confirmation, got ${result.status}`);
    }
    expect(result.seededRows).toEqual([
      expect.objectContaining({ model: "Session", label: "Opening Keynote" }),
    ]);
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it("succeeds when publishWithSeededRows is explicitly true", async () => {
    mockExisting("DRAFT");
    mocks.sessionFindMany.mockResolvedValue([
      { id: "ses_1", title: "Opening Keynote", seedBatch: BATCH },
    ]);

    const result = await updateEventDetails("event-1", publishPayload, {
      publishWithSeededRows: true,
    });
    expect(result.status).toBe("updated");
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: "event-1" },
      data: expect.objectContaining({ status: "PUBLISHED" }),
    });
  });

  it("does not treat a truthy non-true override as permission to publish", async () => {
    mockExisting("DRAFT");
    mocks.ticketTypeFindMany.mockResolvedValue([
      { id: "tt_1", name: "General Admission", seedBatch: BATCH },
    ]);

    const result = await updateEventDetails("event-1", publishPayload, {
      publishWithSeededRows: "yes" as unknown as boolean,
    });
    expect(result.status).toBe("needs_seeded_confirmation");
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it("succeeds transitioning to PUBLISHED when there are zero seeded rows (no override)", async () => {
    mockExisting("DRAFT");

    const result = await updateEventDetails("event-1", publishPayload);
    expect(result.status).toBe("updated");
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: "event-1" },
      data: expect.objectContaining({ status: "PUBLISHED" }),
    });
  });

  it("does not re-check seeded rows when the event is already PUBLISHED", async () => {
    mockExisting("PUBLISHED");
    mocks.sessionFindMany.mockResolvedValue([
      { id: "ses_1", title: "Opening Keynote", seedBatch: BATCH },
    ]);

    const result = await updateEventDetails("event-1", publishPayload);
    expect(result.status).toBe("updated");
    expect(mocks.sessionFindMany).not.toHaveBeenCalled();
    expect(mocks.eventUpdate).toHaveBeenCalled();
  });

  it("fail-closes when the seeded-row query throws — publish is refused, not allowed", async () => {
    mockExisting("DRAFT");
    mocks.sessionFindMany.mockRejectedValue(new Error("db timeout"));

    await expect(updateEventDetails("event-1", publishPayload)).rejects.toThrow(
      SEEDED_PUBLISH_CHECK_FAILED_PREFIX
    );
    await expect(
      updateEventDetails("event-1", publishPayload, {
        publishWithSeededRows: true,
      })
    ).rejects.toThrow(SEEDED_PUBLISH_CHECK_FAILED_PREFIX);
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it("reads through tx, not root: a stale top-level prisma view must not affect the decision", async () => {
    mockExisting("DRAFT");
    // Root says "seeded row exists" (would block if consulted). tx — the
    // one actually inside the transaction — says "no seeded rows" (safe).
    // A regression that moved the check back before `$transaction`, or
    // that read through `prisma` instead of `tx` inside it, would see the
    // root's blocked view and this assertion would fail.
    mocks.rootSessionFindMany.mockResolvedValue([
      { id: "ses_stale", title: "Stale Root View", seedBatch: BATCH },
    ]);
    mocks.sessionFindMany.mockResolvedValue([]);

    const result = await updateEventDetails("event-1", publishPayload);
    expect(result.status).toBe("updated");
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: "event-1" },
      data: expect.objectContaining({ status: "PUBLISHED" }),
    });
    expect(mocks.rootSessionFindMany).not.toHaveBeenCalled();
  });
});
