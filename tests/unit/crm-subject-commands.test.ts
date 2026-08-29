/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveCrmSubject: vi.fn(),
  crmNoteCreate: vi.fn(),
  crmTaskCreate: vi.fn(),
  crmTagUpsert: vi.fn(),
  crmTagAssignmentUpsert: vi.fn(),
  recordCrmActivity: vi.fn(),
}));

vi.mock("@/lib/crm/subject", () => ({
  resolveCrmSubject: (...args: unknown[]) =>
    mocks.resolveCrmSubject(...args),
}));

vi.mock("@/lib/crm/activity", () => ({
  recordCrmActivity: (...args: unknown[]) =>
    mocks.recordCrmActivity(...args),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    crmNote: { create: mocks.crmNoteCreate },
    crmTask: { create: mocks.crmTaskCreate },
    crmTag: { upsert: mocks.crmTagUpsert },
    crmTagAssignment: { upsert: mocks.crmTagAssignmentUpsert },
  },
}));

import {
  addCrmNote,
  addCrmTask,
  assertCrmSubject,
  assignCrmTag,
} from "@/lib/crm/subject-commands";
import {
  addCrmNote as legacyAddCrmNote,
  addCrmTask as legacyAddCrmTask,
  assignCrmTag as legacyAssignCrmTag,
} from "@/lib/crm/local";

function expectNoWrites() {
  expect(mocks.crmNoteCreate).not.toHaveBeenCalled();
  expect(mocks.crmTaskCreate).not.toHaveBeenCalled();
  expect(mocks.crmTagUpsert).not.toHaveBeenCalled();
  expect(mocks.crmTagAssignmentUpsert).not.toHaveBeenCalled();
  expect(mocks.recordCrmActivity).not.toHaveBeenCalled();
}

describe("CRM subject commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveCrmSubject.mockResolvedValue({
      kind: "SPEAKER",
      id: "speaker-1",
    });
  });

  it("rejects an invalid kind without querying or writing", async () => {
    await expect(
      addCrmNote({
        eventId: "event-1",
        subjectKind: "NOT_A_KIND",
        subjectId: "speaker-1",
        body: "Follow up",
      }),
    ).resolves.toEqual({ ok: false, error: "Invalid CRM subject kind" });

    expect(mocks.resolveCrmSubject).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it("preserves the event-scoped missing-subject error before validation", async () => {
    mocks.resolveCrmSubject.mockResolvedValue(null);

    await expect(
      addCrmTask({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "missing",
        title: "",
        dueAtIso: "not-a-date",
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Subject not found for this event",
    });

    expect(mocks.resolveCrmSubject).toHaveBeenCalledTimes(1);
    expect(mocks.resolveCrmSubject).toHaveBeenCalledWith(
      "event-1",
      "SPEAKER",
      "missing",
    );
    expectNoWrites();
  });

  it("shares the same subject assertion contract", async () => {
    await expect(
      assertCrmSubject("event-1", "SPEAKER", "speaker-1"),
    ).resolves.toEqual({ ok: true, kind: "SPEAKER" });
    expect(mocks.resolveCrmSubject).toHaveBeenCalledWith(
      "event-1",
      "SPEAKER",
      "speaker-1",
    );
  });

  it("preserves note, task, and tag validation after subject resolution", async () => {
    await expect(
      addCrmNote({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        body: "   ",
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Note must be 1–8000 characters",
    });
    await expect(
      addCrmTask({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        title: "",
        dueAtIso: "not-a-date",
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Task title must be 1–240 characters",
    });
    await expect(
      assignCrmTag({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        tagName: "  ",
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Tag name must be 1–64 characters",
    });

    expect(mocks.resolveCrmSubject).toHaveBeenCalledTimes(3);
    expectNoWrites();
  });

  it("defaults all commands to normalized dry-run previews with no writes", async () => {
    await expect(
      addCrmNote({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        body: "  Follow up  ",
      }),
    ).resolves.toEqual({
      ok: true,
      dryRun: true,
      preview: {
        body: "Follow up",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      },
    });
    await expect(
      addCrmTask({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        title: "  Send deck  ",
        dueAtIso: "2026-09-15T13:00:00-04:00",
      }),
    ).resolves.toEqual({
      ok: true,
      dryRun: true,
      preview: {
        title: "Send deck",
        dueAt: "2026-09-15T17:00:00.000Z",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      },
    });
    await expect(
      assignCrmTag({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        tagName: "  VIP   lead  ",
      }),
    ).resolves.toEqual({
      ok: true,
      dryRun: true,
      preview: {
        tagName: "VIP lead",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      },
    });

    expectNoWrites();
  });

  it("preserves invalid and blank task date handling", async () => {
    await expect(
      addCrmTask({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        title: "Send deck",
        dueAtIso: "not-a-date",
      }),
    ).resolves.toEqual({ ok: false, error: "Invalid due date" });

    await expect(
      addCrmTask({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        title: "Send deck",
        dueAtIso: "   ",
      }),
    ).resolves.toEqual({
      ok: true,
      dryRun: true,
      preview: {
        title: "Send deck",
        dueAt: null,
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      },
    });
    expectNoWrites();
  });

  it("writes a normalized note before recording the preserved activity", async () => {
    mocks.crmNoteCreate.mockResolvedValue({ id: "note-1" });
    mocks.recordCrmActivity.mockResolvedValue({ id: "activity-1" });

    await expect(
      addCrmNote({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        body: "  Follow up  ",
        actorClerkId: "admin-1",
        dryRun: false,
      }),
    ).resolves.toEqual({
      ok: true,
      dryRun: false,
      applied: {
        noteId: "note-1",
        body: "Follow up",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      },
    });
    expect(mocks.crmNoteCreate).toHaveBeenCalledWith({
      data: {
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectKindKey: "speaker",
        subjectId: "speaker-1",
        body: "Follow up",
        createdByClerkId: "admin-1",
      },
      select: { id: true },
    });
    expect(mocks.recordCrmActivity).toHaveBeenCalledWith({
      eventId: "event-1",
      subjectKind: "SPEAKER",
      subjectId: "speaker-1",
      kind: "note_added",
      summary: "Note added",
      actorClerkId: "admin-1",
      payload: { noteId: "note-1" },
    });
    expect(mocks.crmNoteCreate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.recordCrmActivity.mock.invocationCallOrder[0],
    );
  });

  it("writes a dated task before recording the preserved activity", async () => {
    mocks.crmTaskCreate.mockResolvedValue({ id: "task-1" });
    mocks.recordCrmActivity.mockResolvedValue({ id: "activity-1" });

    await expect(
      addCrmTask({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        title: "  Send deck  ",
        dueAtIso: "2026-09-15T13:00:00-04:00",
        dryRun: false,
      }),
    ).resolves.toEqual({
      ok: true,
      dryRun: false,
      applied: {
        taskId: "task-1",
        title: "Send deck",
        dueAt: "2026-09-15T17:00:00.000Z",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      },
    });
    expect(mocks.crmTaskCreate).toHaveBeenCalledWith({
      data: {
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectKindKey: "speaker",
        subjectId: "speaker-1",
        title: "Send deck",
        dueAt: new Date("2026-09-15T17:00:00.000Z"),
        createdByClerkId: null,
      },
      select: { id: true },
    });
    expect(mocks.recordCrmActivity).toHaveBeenCalledWith({
      eventId: "event-1",
      subjectKind: "SPEAKER",
      subjectId: "speaker-1",
      kind: "task_created",
      summary: "Task created: Send deck",
      actorClerkId: null,
      payload: { taskId: "task-1" },
    });
    expect(mocks.crmTaskCreate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.recordCrmActivity.mock.invocationCallOrder[0],
    );
  });

  it("preserves tag and assignment upserts before recording activity", async () => {
    mocks.crmTagUpsert.mockResolvedValue({ id: "tag-1", name: "VIP lead" });
    mocks.crmTagAssignmentUpsert.mockResolvedValue({ id: "assignment-1" });
    mocks.recordCrmActivity.mockResolvedValue({ id: "activity-1" });

    await expect(
      assignCrmTag({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        tagName: "  VIP   lead  ",
        actorClerkId: "admin-1",
        dryRun: false,
      }),
    ).resolves.toEqual({
      ok: true,
      dryRun: false,
      applied: {
        tagId: "tag-1",
        tagName: "VIP lead",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
      },
    });
    expect(mocks.crmTagUpsert).toHaveBeenCalledWith({
      where: { eventId_name: { eventId: "event-1", name: "VIP lead" } },
      create: { eventId: "event-1", name: "VIP lead" },
      update: {},
      select: { id: true, name: true },
    });
    expect(mocks.crmTagAssignmentUpsert).toHaveBeenCalledWith({
      where: {
        tagId_subjectKind_subjectId: {
          tagId: "tag-1",
          subjectKind: "SPEAKER",
          subjectId: "speaker-1",
        },
      },
      create: {
        tagId: "tag-1",
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectKindKey: "speaker",
        subjectId: "speaker-1",
      },
      update: {},
    });
    expect(mocks.recordCrmActivity).toHaveBeenCalledWith({
      eventId: "event-1",
      subjectKind: "SPEAKER",
      subjectId: "speaker-1",
      kind: "tag_added",
      summary: "Tag added: VIP lead",
      actorClerkId: "admin-1",
      payload: { tagId: "tag-1", name: "VIP lead" },
    });
    expect(mocks.crmTagUpsert.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.crmTagAssignmentUpsert.mock.invocationCallOrder[0],
    );
    expect(
      mocks.crmTagAssignmentUpsert.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.recordCrmActivity.mock.invocationCallOrder[0]);
  });

  it("keeps the crm/local compatibility exports wired to the focused commands", () => {
    expect(legacyAddCrmNote).toBe(addCrmNote);
    expect(legacyAddCrmTask).toBe(addCrmTask);
    expect(legacyAssignCrmTag).toBe(assignCrmTag);
  });
});
