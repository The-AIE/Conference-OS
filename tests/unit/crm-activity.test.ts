/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  unexpectedAccesses: [] as string[],
}));

vi.mock("@/lib/db", () => {
  const crmActivity = new Proxy(
    {
      create: (...args: unknown[]) => mocks.create(...args),
    },
    {
      get(target, property, receiver) {
        if (property !== "create") {
          mocks.unexpectedAccesses.push(`crmActivity.${String(property)}`);
          throw new Error(
            `Unexpected CRM activity access: ${String(property)}`,
          );
        }
        return Reflect.get(target, property, receiver);
      },
    },
  );

  return {
    prisma: new Proxy(
      { crmActivity },
      {
        get(target, property, receiver) {
          if (property !== "crmActivity") {
            mocks.unexpectedAccesses.push(`prisma.${String(property)}`);
            throw new Error(`Unexpected Prisma access: ${String(property)}`);
          }
          return Reflect.get(target, property, receiver);
        },
      },
    ),
  };
});

import { recordCrmActivity } from "@/lib/crm/activity";
import { recordCrmActivity as legacyRecordCrmActivity } from "@/lib/crm/local";

describe("recordCrmActivity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.unexpectedAccesses.length = 0;
  });

  it("keeps the legacy export wired to the focused writer", () => {
    expect(legacyRecordCrmActivity).toBe(recordCrmActivity);
  });

  it("dual-writes subject kind fields and returns the unchanged created row", async () => {
    const created = {
      id: "activity-1",
      eventId: "event-1",
      subjectKind: "SPEAKER",
      subjectKindKey: "speaker",
    };
    mocks.create.mockResolvedValue(created);

    await expect(
      recordCrmActivity({
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectId: "speaker-1",
        kind: "note_added",
        summary: "Note added",
        actorClerkId: "user-1",
        payload: {
          noteId: "note-1",
          imported: false,
          attempts: 1,
          extra: null,
        },
      }),
    ).resolves.toBe(created);

    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith({
      data: {
        eventId: "event-1",
        subjectKind: "SPEAKER",
        subjectKindKey: "speaker",
        subjectId: "speaker-1",
        kind: "note_added",
        summary: "Note added",
        actorClerkId: "user-1",
        payload: {
          noteId: "note-1",
          imported: false,
          attempts: 1,
          extra: null,
        },
      },
    });
    expect(mocks.unexpectedAccesses).toEqual([]);
  });

  it("normalizes an omitted actor to null and leaves payload undefined", async () => {
    const created = { id: "activity-2" };
    mocks.create.mockResolvedValue(created);

    await expect(
      recordCrmActivity({
        eventId: "event-1",
        subjectKind: "EVENT_SPONSOR",
        subjectId: "sponsor-1",
        kind: "stage_changed",
        summary: "Pipeline stage changed",
      }),
    ).resolves.toBe(created);

    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith({
      data: {
        eventId: "event-1",
        subjectKind: "EVENT_SPONSOR",
        subjectKindKey: "event_sponsor",
        subjectId: "sponsor-1",
        kind: "stage_changed",
        summary: "Pipeline stage changed",
        actorClerkId: null,
        payload: undefined,
      },
    });
    expect(mocks.unexpectedAccesses).toEqual([]);
  });
});
