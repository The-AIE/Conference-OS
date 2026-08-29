/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as LocalCoreModule from "../../src/lib/crm/local-core";

const mocks = vi.hoisted(() => ({
  crmNoteFindMany: vi.fn(),
  crmTaskFindMany: vi.fn(),
  crmTagAssignmentFindMany: vi.fn(),
  crmActivityFindMany: vi.fn(),
  registrationFindFirst: vi.fn(),
  broadcastRecipientFindMany: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  resolveCrmSubject: vi.fn(),
  buildRegistrationSystemTimeline: vi.fn(),
  mergeCrmTimeline: vi.fn(),
  resolvePipelineStage: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    crmNote: { findMany: mocks.crmNoteFindMany },
    crmTask: { findMany: mocks.crmTaskFindMany },
    crmTagAssignment: { findMany: mocks.crmTagAssignmentFindMany },
    crmActivity: { findMany: mocks.crmActivityFindMany },
    registration: { findFirst: mocks.registrationFindFirst },
    broadcastRecipient: { findMany: mocks.broadcastRecipientFindMany },
    eventSponsor: { findFirst: mocks.eventSponsorFindFirst },
  },
}));

vi.mock("@/lib/crm/subject", () => ({
  resolveCrmSubject: mocks.resolveCrmSubject,
}));

vi.mock("@/lib/crm/local-core", async (importOriginal) => {
  const actual = await importOriginal<typeof LocalCoreModule>();
  return {
    ...actual,
    buildRegistrationSystemTimeline: (
      input: Parameters<typeof actual.buildRegistrationSystemTimeline>[0],
    ) => {
      mocks.buildRegistrationSystemTimeline(input);
      return actual.buildRegistrationSystemTimeline(input);
    },
    mergeCrmTimeline: (
      systemItems: Parameters<typeof actual.mergeCrmTimeline>[0],
      crmItems: Parameters<typeof actual.mergeCrmTimeline>[1],
    ) => {
      mocks.mergeCrmTimeline(systemItems, crmItems);
      return actual.mergeCrmTimeline(systemItems, crmItems);
    },
    resolvePipelineStage: (
      input: Parameters<typeof actual.resolvePipelineStage>[0],
    ) => {
      mocks.resolvePipelineStage(input);
      return actual.resolvePipelineStage(input);
    },
  };
});

import {
  buildSubjectTimeline as buildSubjectTimelineCompat,
  getCrmSubjectBundle as getCrmSubjectBundleCompat,
  loadCrmSubjectEnrichment as loadCrmSubjectEnrichmentCompat,
} from "../../src/lib/crm/local";
import {
  buildSubjectTimeline,
  getCrmSubjectBundle,
  loadCrmSubjectEnrichment,
} from "../../src/lib/crm/subject-bundle";

const detail = {
  kind: "SPEAKER" as const,
  id: "speaker-1",
  name: "Ada Lovelace",
  email: "ada@example.test",
  organization: "Analytical Engines",
  roles: ["Speaker"],
  extra: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.crmNoteFindMany.mockReset().mockResolvedValue([]);
  mocks.crmTaskFindMany.mockReset().mockResolvedValue([]);
  mocks.crmTagAssignmentFindMany.mockReset().mockResolvedValue([]);
  mocks.crmActivityFindMany.mockReset().mockResolvedValue([]);
  mocks.registrationFindFirst.mockReset().mockResolvedValue(null);
  mocks.broadcastRecipientFindMany.mockReset().mockResolvedValue([]);
  mocks.eventSponsorFindFirst.mockReset().mockResolvedValue(null);
  mocks.resolveCrmSubject.mockReset().mockResolvedValue(null);
});

describe("CRM subject bundle module boundary", () => {
  it("keeps compatibility exports as the exact focused function references", () => {
    expect(loadCrmSubjectEnrichmentCompat).toBe(loadCrmSubjectEnrichment);
    expect(buildSubjectTimelineCompat).toBe(buildSubjectTimeline);
    expect(getCrmSubjectBundleCompat).toBe(getCrmSubjectBundle);
  });

  it("is server-only, imports the focused resolver, and never reverses into the compatibility barrel", () => {
    const source = readFileSync(
      new URL("../../src/lib/crm/subject-bundle.ts", import.meta.url),
      "utf8",
    );

    expect(source).toContain('import "server-only";');
    expect(source).toContain('from "@/lib/crm/subject";');
    expect(source).not.toMatch(/from ["']@\/lib\/crm\/local["']/);
    expect(source).not.toMatch(/from ["']\.\/?local["']/);
  });
});

describe("loadCrmSubjectEnrichment", () => {
  it("preserves all predicates, orderings, limits, selects, and ISO/null DTO mapping", async () => {
    mocks.crmNoteFindMany.mockResolvedValue([
      {
        id: "note-1",
        body: "Follow up",
        createdAt: new Date("2026-08-29T10:00:00.000Z"),
        createdByClerkId: "user-1",
      },
    ]);
    mocks.crmTaskFindMany.mockResolvedValue([
      {
        id: "task-1",
        title: "Send deck",
        dueAt: new Date("2026-09-01T12:00:00.000Z"),
        completedAt: null,
        createdAt: new Date("2026-08-29T11:00:00.000Z"),
      },
      {
        id: "task-2",
        title: "Closed task",
        dueAt: null,
        completedAt: new Date("2026-08-30T12:00:00.000Z"),
        createdAt: new Date("2026-08-29T12:00:00.000Z"),
      },
    ]);
    mocks.crmTagAssignmentFindMany.mockResolvedValue([
      {
        id: "assignment-1",
        tag: { id: "tag-1", name: "VIP", color: "#123456" },
      },
    ]);
    mocks.crmActivityFindMany.mockResolvedValue([
      {
        id: "activity-1",
        kind: "note_added",
        summary: "Note added",
        createdAt: new Date("2026-08-29T13:00:00.000Z"),
        actorClerkId: null,
      },
    ]);

    await expect(
      loadCrmSubjectEnrichment("event-1", "SPEAKER", "speaker-1"),
    ).resolves.toEqual({
      notes: [
        {
          id: "note-1",
          body: "Follow up",
          createdAt: "2026-08-29T10:00:00.000Z",
          createdByClerkId: "user-1",
        },
      ],
      tasks: [
        {
          id: "task-1",
          title: "Send deck",
          dueAt: "2026-09-01T12:00:00.000Z",
          completedAt: null,
          createdAt: "2026-08-29T11:00:00.000Z",
        },
        {
          id: "task-2",
          title: "Closed task",
          dueAt: null,
          completedAt: "2026-08-30T12:00:00.000Z",
          createdAt: "2026-08-29T12:00:00.000Z",
        },
      ],
      tags: [
        {
          assignmentId: "assignment-1",
          id: "tag-1",
          name: "VIP",
          color: "#123456",
        },
      ],
      activities: [
        {
          id: "activity-1",
          kind: "note_added",
          summary: "Note added",
          createdAt: "2026-08-29T13:00:00.000Z",
          actorClerkId: null,
        },
      ],
    });

    const where = {
      eventId: "event-1",
      subjectKind: "SPEAKER",
      subjectId: "speaker-1",
    };
    expect(mocks.crmNoteFindMany).toHaveBeenCalledWith({
      where,
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    expect(mocks.crmTaskFindMany).toHaveBeenCalledWith({
      where,
      orderBy: [
        { completedAt: "asc" },
        { dueAt: "asc" },
        { createdAt: "desc" },
      ],
      take: 100,
    });
    expect(mocks.crmTagAssignmentFindMany).toHaveBeenCalledWith({
      where,
      select: {
        id: true,
        tag: { select: { id: true, name: true, color: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    expect(mocks.crmActivityFindMany).toHaveBeenCalledWith({
      where,
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  });

  it("propagates a Prisma error unchanged", async () => {
    const sentinel = new Error("note query failed");
    mocks.crmNoteFindMany.mockRejectedValue(sentinel);

    await expect(
      loadCrmSubjectEnrichment("event-1", "SPEAKER", "speaker-1"),
    ).rejects.toBe(sentinel);
  });
});

describe("buildSubjectTimeline registration composition", () => {
  it("preserves scoped reads, the broadcast mapper, helper delegation, and CRM-winning merge order", async () => {
    const createdAt = new Date("2026-08-01T09:00:00.000Z");
    const checkInAt = new Date("2026-08-02T09:00:00.000Z");
    const sentAt = new Date("2026-08-03T09:00:00.000Z");
    mocks.crmActivityFindMany.mockResolvedValue([
      {
        id: "activity-newest",
        kind: "note_added",
        summary: "Newest activity",
        createdAt: new Date("2026-08-05T09:00:00.000Z"),
      },
      {
        id: "reg-created-registration-1",
        kind: "manual_override",
        summary: "CRM collision wins",
        createdAt: new Date("2026-08-04T09:00:00.000Z"),
      },
    ]);
    mocks.registrationFindFirst.mockResolvedValue({
      id: "registration-1",
      createdAt,
      checkInAt,
      status: "CONFIRMED",
      email: "historically-selected@example.test",
    });
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      {
        id: "recipient-1",
        broadcast: { subject: "Welcome", sentAt },
      },
      {
        id: "recipient-defensive-null",
        broadcast: { subject: "Unsent", sentAt: null },
      },
    ]);

    const result = await buildSubjectTimeline(
      "event-1",
      "REGISTRATION",
      "registration-1",
      { ...detail, kind: "REGISTRATION", id: "registration-1" },
    );

    expect(mocks.crmActivityFindMany).toHaveBeenCalledWith({
      where: {
        eventId: "event-1",
        subjectKind: "REGISTRATION",
        subjectId: "registration-1",
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith({
      where: { id: "registration-1", eventId: "event-1" },
      select: {
        id: true,
        createdAt: true,
        checkInAt: true,
        status: true,
        email: true,
      },
    });
    expect(mocks.broadcastRecipientFindMany).toHaveBeenCalledWith({
      where: {
        registrationId: "registration-1",
        broadcast: { eventId: "event-1", sentAt: { not: null } },
      },
      select: {
        id: true,
        broadcast: { select: { subject: true, sentAt: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    expect(mocks.buildRegistrationSystemTimeline).toHaveBeenCalledWith({
      registrationId: "registration-1",
      createdAt,
      checkInAt,
      status: "CONFIRMED",
      broadcastHits: [
        { id: "recipient-1", sentAt, subject: "Welcome" },
      ],
    });
    expect(mocks.mergeCrmTimeline).toHaveBeenCalledWith(
      [
        {
          id: "reg-created-registration-1",
          kind: "registered",
          summary: "Registered (CONFIRMED)",
          at: createdAt,
          source: "system",
        },
        {
          id: "reg-checkin-registration-1",
          kind: "checked_in",
          summary: "Checked in",
          at: checkInAt,
          source: "system",
        },
        {
          id: "broadcast-recipient-1",
          kind: "broadcast",
          summary: "Received broadcast: Welcome",
          at: sentAt,
          source: "system",
        },
      ],
      [
        {
          id: "activity-newest",
          kind: "note_added",
          summary: "Newest activity",
          at: new Date("2026-08-05T09:00:00.000Z"),
          source: "crm",
        },
        {
          id: "reg-created-registration-1",
          kind: "manual_override",
          summary: "CRM collision wins",
          at: new Date("2026-08-04T09:00:00.000Z"),
          source: "crm",
        },
      ],
    );
    expect(result.map((item) => [item.id, item.summary])).toEqual([
      ["activity-newest", "Newest activity"],
      ["reg-created-registration-1", "CRM collision wins"],
      ["broadcast-recipient-1", "Received broadcast: Welcome"],
      ["reg-checkin-registration-1", "Checked in"],
    ]);
  });

  it("short-circuits the broadcast query when the scoped registration is absent", async () => {
    mocks.crmActivityFindMany.mockResolvedValue([
      {
        id: "activity-1",
        kind: "note_added",
        summary: "Activity",
        createdAt: new Date("2026-08-05T09:00:00.000Z"),
      },
    ]);

    await expect(
      buildSubjectTimeline("event-1", "REGISTRATION", "missing", {
        ...detail,
        kind: "REGISTRATION",
        id: "missing",
      }),
    ).resolves.toEqual([
      {
        id: "activity-1",
        kind: "note_added",
        summary: "Activity",
        at: new Date("2026-08-05T09:00:00.000Z"),
        source: "crm",
      },
    ]);
    expect(mocks.broadcastRecipientFindMany).not.toHaveBeenCalled();
    expect(mocks.buildRegistrationSystemTimeline).not.toHaveBeenCalled();
  });

  it("propagates a registration lookup error unchanged", async () => {
    const sentinel = new Error("registration lookup failed");
    mocks.registrationFindFirst.mockRejectedValue(sentinel);

    await expect(
      buildSubjectTimeline("event-1", "REGISTRATION", "registration-1", {
        ...detail,
        kind: "REGISTRATION",
        id: "registration-1",
      }),
    ).rejects.toBe(sentinel);
  });
});

describe("buildSubjectTimeline sponsor composition", () => {
  it("emits no system records when the scoped deal is absent", async () => {
    await expect(
      buildSubjectTimeline("event-1", "EVENT_SPONSOR", "missing", {
        ...detail,
        kind: "EVENT_SPONSOR",
        id: "missing",
      }),
    ).resolves.toEqual([]);
    expect(mocks.eventSponsorFindFirst).toHaveBeenCalledWith({
      where: { id: "missing", eventId: "event-1" },
      select: {
        id: true,
        createdAt: true,
        paid: true,
        pipelineStage: true,
      },
    });
    expect(mocks.resolvePipelineStage).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "paid",
      paid: true,
      pipelineStage: "PROPOSAL",
      expectedStage: "PAID",
      expectedIds: ["deal-created-deal-1", "deal-paid-deal-1", "deal-stage-deal-1"],
      expectedKinds: ["deal_created", "paid", "stage"],
      expectedSummaries: [
        "Sponsor deal created",
        "Marked paid",
        "Pipeline stage: PAID",
      ],
    },
    {
      label: "unpaid explicit stage",
      paid: false,
      pipelineStage: "PROPOSAL",
      expectedStage: "PROPOSAL",
      expectedIds: ["deal-created-deal-1", "deal-stage-deal-1"],
      expectedKinds: ["deal_created", "stage"],
      expectedSummaries: ["Sponsor deal created", "Pipeline stage: PROPOSAL"],
    },
    {
      label: "unpaid null stage",
      paid: false,
      pipelineStage: null,
      expectedStage: "COMMITTED",
      expectedIds: ["deal-created-deal-1", "deal-stage-deal-1"],
      expectedKinds: ["deal_created", "stage"],
      expectedSummaries: ["Sponsor deal created", "Pipeline stage: COMMITTED"],
    },
  ])("preserves $label helper input and emission order", async (scenario) => {
    const createdAt = new Date("2026-08-10T09:00:00.000Z");
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: "deal-1",
      createdAt,
      paid: scenario.paid,
      pipelineStage: scenario.pipelineStage,
    });

    const result = await buildSubjectTimeline(
      "event-1",
      "EVENT_SPONSOR",
      "deal-1",
      { ...detail, kind: "EVENT_SPONSOR", id: "deal-1" },
    );

    expect(mocks.resolvePipelineStage).toHaveBeenCalledWith({
      paid: scenario.paid,
      pipelineStage: scenario.pipelineStage,
    });
    const systemItems = mocks.mergeCrmTimeline.mock.calls[0][0];
    expect(systemItems.map((item: { id: string }) => item.id)).toEqual(
      scenario.expectedIds,
    );
    expect(systemItems.map((item: { kind: string }) => item.kind)).toEqual(
      scenario.expectedKinds,
    );
    expect(systemItems.map((item: { summary: string }) => item.summary)).toEqual(
      scenario.expectedSummaries,
    );
    expect(systemItems.every((item: { at: Date }) => item.at === createdAt)).toBe(
      true,
    );
    expect(
      systemItems.every(
        (item: { source: string }) => item.source === "system",
      ),
    ).toBe(true);
    expect(result).toEqual(systemItems);
    expect(scenario.expectedSummaries.at(-1)).toBe(
      `Pipeline stage: ${scenario.expectedStage}`,
    );
  });
});

describe("buildSubjectTimeline epoch subjects", () => {
  it.each([
    ["SPEAKER", ["Keynote speaker"], "Keynote speaker record"],
    ["PARTNER", [], "PARTNER record"],
  ] as const)(
    "uses only the supplied %s detail roles and performs no second subject lookup",
    async (kind, roles, summary) => {
      const result = await buildSubjectTimeline("event-1", kind, "subject-1", {
        ...detail,
        kind,
        id: "subject-1",
        roles: [...roles],
      });

      expect(result).toEqual([
        {
          id: `subject-${kind}-subject-1`,
          kind: "record",
          summary,
          at: new Date(0),
          source: "system",
        },
      ]);
      expect(mocks.resolveCrmSubject).not.toHaveBeenCalled();
      expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
      expect(mocks.eventSponsorFindFirst).not.toHaveBeenCalled();
    },
  );
});

describe("getCrmSubjectBundle", () => {
  it("returns null after resolution with zero enrichment or timeline reads", async () => {
    await expect(
      getCrmSubjectBundle("event-1", "unknown", "subject-1"),
    ).resolves.toBeNull();
    expect(mocks.resolveCrmSubject).toHaveBeenCalledWith(
      "event-1",
      "unknown",
      "subject-1",
    );
    expect(mocks.crmNoteFindMany).not.toHaveBeenCalled();
    expect(mocks.crmTaskFindMany).not.toHaveBeenCalled();
    expect(mocks.crmTagAssignmentFindMany).not.toHaveBeenCalled();
    expect(mocks.crmActivityFindMany).not.toHaveBeenCalled();
  });

  it("runs resolve then enrichment then timeline without overlap and binds canonical detail.kind", async () => {
    let finishNotes!: (rows: unknown[]) => void;
    mocks.resolveCrmSubject.mockResolvedValue(detail);
    mocks.crmNoteFindMany.mockReturnValue(
      new Promise((resolve) => {
        finishNotes = resolve;
      }),
    );
    mocks.crmActivityFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "activity-1",
          kind: "note_added",
          summary: "Note added",
          createdAt: new Date("2026-08-29T13:00:00.000Z"),
        },
      ]);

    const resultPromise = getCrmSubjectBundle(
      "event-1",
      "caller-kind-is-not-canonical",
      "speaker-1",
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.resolveCrmSubject).toHaveBeenCalledWith(
      "event-1",
      "caller-kind-is-not-canonical",
      "speaker-1",
    );
    expect(mocks.crmNoteFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.crmTaskFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.crmTagAssignmentFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.crmActivityFindMany).toHaveBeenCalledTimes(1);

    finishNotes([]);
    const result = await resultPromise;

    expect(mocks.crmActivityFindMany).toHaveBeenCalledTimes(2);
    for (const finder of [
      mocks.crmNoteFindMany,
      mocks.crmTaskFindMany,
      mocks.crmTagAssignmentFindMany,
    ]) {
      expect(finder.mock.calls[0][0].where).toEqual({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      });
    }
    expect(mocks.crmActivityFindMany).toHaveBeenNthCalledWith(1, {
      where: {
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    expect(mocks.crmActivityFindMany).toHaveBeenNthCalledWith(2, {
      where: {
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    expect(mocks.resolveCrmSubject.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.crmNoteFindMany.mock.invocationCallOrder[0],
    );
    expect(mocks.crmNoteFindMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.crmActivityFindMany.mock.invocationCallOrder[1],
    );
    expect(Object.keys(result ?? {}).sort()).toEqual([
      "activities",
      "notes",
      "subject",
      "tags",
      "tasks",
      "timeline",
    ]);
    expect(result?.subject).toBe(detail);
    expect(result?.timeline).toEqual([
      {
        id: "activity-1",
        kind: "note_added",
        summary: "Note added",
        at: "2026-08-29T13:00:00.000Z",
        source: "crm",
      },
      {
        id: "subject-SPEAKER-speaker-1",
        kind: "record",
        summary: "Speaker record",
        at: "1970-01-01T00:00:00.000Z",
        source: "system",
      },
    ]);
    expect(Object.keys(result?.timeline[0] ?? {}).sort()).toEqual([
      "at",
      "id",
      "kind",
      "source",
      "summary",
    ]);
  });

  it("propagates resolver, timeline, and date-conversion failures unchanged", async () => {
    const resolverError = new Error("resolver failed");
    mocks.resolveCrmSubject.mockRejectedValue(resolverError);
    await expect(
      getCrmSubjectBundle("event-1", "SPEAKER", "speaker-1"),
    ).rejects.toBe(resolverError);

    const timelineError = new Error("timeline failed");
    mocks.resolveCrmSubject.mockResolvedValue(detail);
    mocks.crmActivityFindMany
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(timelineError);
    await expect(
      getCrmSubjectBundle("event-1", "SPEAKER", "speaker-1"),
    ).rejects.toBe(timelineError);

    const conversionError = new Error("date conversion failed");
    class ThrowingIsoDate extends Date {
      override toISOString(): string {
        throw conversionError;
      }
    }
    mocks.crmActivityFindMany.mockReset();
    mocks.crmActivityFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "activity-1",
          kind: "note_added",
          summary: "Note added",
          createdAt: new ThrowingIsoDate("2026-08-29T13:00:00.000Z"),
        },
      ]);
    await expect(
      getCrmSubjectBundle("event-1", "SPEAKER", "speaker-1"),
    ).rejects.toBe(conversionError);
  });
});
