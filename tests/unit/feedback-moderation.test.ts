/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { unpublishedSessionFixture, unpublishedScheduleFixture, createFeedbackHarness } from "../fixtures/mcp-feedback-fixture";
const mocks = vi.hoisted(() => ({
  client: undefined as unknown,
  revalidate: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return mocks.client;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
import * as readers from "@/lib/feedback-queries";
import {
  moderateSessionReview,
  moderateEventReview,
  moderateTestimonial,
  revalidateFeedback,
} from "@/lib/feedback-moderation";
let h: ReturnType<typeof createFeedbackHarness>, db: PrismaClient;
beforeEach(() => {
  h = createFeedbackHarness();
  db = h.database() as unknown as PrismaClient;
  mocks.client = db;
  mocks.revalidate.mockClear();
});
const actor = {
  keyId: "synthetic-key",
  eventId: "event-a",
  role: "event_admin" as const,
  scopes: ["mcp"],
};
const models = [
  {
    model: "sessionReview",
    write: moderateSessionReview,
    read: readers.listSessionReviewsForEvent,
  },
  {
    model: "eventReview",
    write: moderateEventReview,
    read: readers.listEventReviewsForEvent,
  },
  {
    model: "eventTestimonial",
    write: moderateTestimonial,
    read: readers.listTestimonialsForEvent,
  },
] as const;
it.each(models)("$model reads only the authorized event and public status/consent intersection", async ({ model, read }) => {
    const q = { eventId: "event-a", cursor: null, pageSize: 100 };
    const publicRows = await read(db, { ...q, view: "public" });
    expect(publicRows.rows).toHaveLength(1);
    expect(publicRows.rows[0].id).toContain("APPROVED");
    if (model === "eventTestimonial")
      expect(publicRows.rows[0].id).toContain("yes");
    expect(
      (await read(db, { ...q, view: "public", status: "PENDING" })).rows,
    ).toEqual([]);
    const queue = await read(db, { ...q, view: "moderation" });
    expect(queue.rows.length).toBe(model === "eventTestimonial" ? 6 : 3);
    expect(queue.rows.every((r) => r.id.includes("event-a"))).toBe(true);
    h.state.event[0].visibility = "PRIVATE";
    expect((await read(db, { ...q, view: "public" })).rows).toEqual([]);
  });
it.each(models)("$model compares expectations first and commits only within the supplied transaction", async ({ model, write }) => {
    const row = h.state[model].find(
      (r) =>
        r.id ===
        `${model === "sessionReview" ? "sr" : model === "eventReview" ? "er" : "tm"}-event-a-PENDING${model === "eventTestimonial" ? "-no" : ""}`,
    )!;
    const id = row.id as string,
      snapshot = structuredClone(h.state);
    const preview = await write(
      db,
      "event-a",
      id,
      { isHighlighted: true },
      actor,
      { kind: "mcp", dryRun: true },
    );
    expect(preview.code).toBe("preview");
    expect(h.state).toEqual(snapshot);
    expect(
      (
        await write(db, "event-a", id, { isHighlighted: false }, actor, {
          kind: "mcp",
          dryRun: true,
          expectedStatus: "APPROVED",
        })
      ).code,
    ).toBe("conflict");
    expect(
      (
        await write(db, "event-a", id, { isHighlighted: false }, actor, {
          kind: "organizer",
        })
      ).code,
    ).toBe("no_change");
    expect(h.writes).toBe(1);
    expect(h.state.auditLog).toEqual([]);
    const commit = () =>
      db.$transaction(async (tx) =>
        write(
          tx,
          "event-a",
          id,
          { status: "APPROVED", isHighlighted: true },
          actor,
          {
            kind: "mcp",
            dryRun: false,
            expectedStatus: "PENDING",
            expectedIsHighlighted: false,
          },
        ),
      );
    h.auditFailure = true;
    await expect(commit()).rejects.toThrow("private-subject audit failure");
    expect(h.state).toEqual(snapshot);
    expect(mocks.revalidate).not.toHaveBeenCalled();
    h.auditFailure = false;
    const result = await commit();
    revalidateFeedback(result);
    expect(result.row).toMatchObject({
      status: "APPROVED",
      isHighlighted: true,
    });
    expect(h.state.auditLog).toHaveLength(1);
    expect(h.state.auditLog[0].diff).toEqual({
      before: { status: "PENDING", isHighlighted: false },
      after: { status: "APPROVED", isHighlighted: true },
      principalType: "API_KEY",
    });
    const paths =
      model === "sessionReview"
        ? []
        : [
            "/organizer/reviews",
            "/events/event-a",
            "/organizer/events/event-a/settings",
            ...(model === "eventReview"
              ? ["/organizer/events/event-a/reviews", "/events/event-a/review"]
              : []),
          ];
    expect(mocks.revalidate.mock.calls).toEqual(paths.map((p) => [p]));
    await expect(
      write(db, "event-b", id, { status: "APPROVED" }, null, {
        kind: "organizer",
      }),
    ).rejects.toThrow("not_found: Feedback not found");
  });

it.each(models)("$model MCP same-state requests remain unchanged and unaudited", async ({ model, write }) => {
    const row = h.state[model].find(r => r.status === "APPROVED")!;
    const snapshot = structuredClone(h.state);
    for (const dryRun of [false, true]) {
      const result = await db.$transaction(async tx => write(tx, "event-a", row.id as string,
        { status: "APPROVED" }, actor, {
          kind: "mcp", dryRun, expectedStatus: "APPROVED", expectedIsHighlighted: false,
        }));
      expect(result).toMatchObject({ code: "no_change", applied: false, paths: [] });
      revalidateFeedback(result);
      expect(h.state).toEqual(snapshot);
      expect(h.writes).toBe(0);
      expect(h.state.auditLog).toEqual([]);
      expect(mocks.revalidate).not.toHaveBeenCalled();
    }
  });
it.each(models.filter(({ model }) => model !== "sessionReview").flatMap(model => [
  { ...model, patch: { status: "APPROVED" as const } }, { ...model, patch: { isHighlighted: true } },
]))("$model organizer $patch retries revalidate the same scoped paths after a post-commit failure", async ({ model, write, patch }) => {
    const row = h.state[model].find(r => r.status === "PENDING")!;
    const commit = () => db.$transaction(async tx => write(tx, "event-a", row.id as string,
      patch, null, { kind: "organizer" }));
    const first = await commit();
    const paths = [
      "/organizer/reviews", "/events/event-a", "/organizer/events/event-a/settings",
      ...(model === "eventReview" ? ["/organizer/events/event-a/reviews", "/events/event-a/review"] : []),
    ];
    expect(first).toMatchObject({ applied: true, paths, row: patch });
    mocks.revalidate.mockImplementationOnce(() => {}).mockImplementationOnce(() => {
      throw new Error("Revalidation failed");
    });
    expect(() => revalidateFeedback(first)).toThrow("Revalidation failed");
    expect(h.state[model].find(r => r.id === row.id)).toMatchObject(patch);
    const snapshot = structuredClone(h.state);
    const writes = h.writes;
    mocks.revalidate.mockReset();
    const retry = await commit();
    expect(retry).toMatchObject({ code: "no_change", applied: false, paths });
    revalidateFeedback(retry);
    expect(mocks.revalidate.mock.calls).toEqual(paths.map(p => [p]));
    expect(h.state).toEqual(snapshot);
    expect(h.writes).toBe(writes + 1);
    expect(h.state.auditLog).toEqual([]);
  });

it("fills quote pages across hidden profile contexts without exposing scan positions", async () => {
  h.state.event[0].status = "PUBLISHED";
  const session = h.state.session[0],
    quote = h.state.sessionPullQuote.find(
      (r) => r.id === "pq-event-a-PUBLISHED",
    )!;
  h.state.session.push({ ...session, id: "hidden-session", speakerName: null });
  h.state.sessionPullQuote = [];
  for (let i = 0; i < 12; i++)
    h.state.sessionPullQuote.push({
      ...quote,
      id: `q-${String(i).padStart(2, "0")}`,
      sessionId: i % 3 === 0 ? session.id : "hidden-session",
    });
  const q = {
    eventId: "event-a",
    view: "public" as const,
    pageSize: 2,
    cursor: null,
  };
  const first = await readers.listPullQuotesForEvent(db, q);
  expect(first.rows.map((r) => r.id)).toEqual(["q-09", "q-06"]);
  const { decodeKeysetCursor } = await import("@/lib/list-pagination");
  expect(decodeKeysetCursor(first.nextCursor)?.id).toBe("q-06");
  const second = await readers.listPullQuotesForEvent(db, {
    ...q,
    cursor: decodeKeysetCursor(first.nextCursor),
  });
  expect(second.rows.map((r) => r.id)).toEqual(["q-03", "q-00"]);
  expect(second.nextCursor).toBeNull();
});

const publicQuery = { eventId: "event-a", view: "public" as const, cursor: null, pageSize: 1 };
it.each(["session", "schedule"])("hides reviews for unpublished %s while retaining moderation access", async gate => {
  if (gate === "session") h.state.session[0] = structuredClone(unpublishedSessionFixture);
  else h.state.event[0] = structuredClone(unpublishedScheduleFixture);
  expect(await readers.listSessionReviewsForEvent(db, publicQuery)).toEqual({ rows: [], nextCursor: null });
  const queue = await readers.listSessionReviewsForEvent(db, { ...publicQuery, view: "moderation", pageSize: 100 });
  expect(queue.rows.map(r => r.id)).toEqual(["sr-event-a-REJECTED", "sr-event-a-PENDING", "sr-event-a-APPROVED"]);
});
it.each(["window", "membership", "profile"])("completed quotes retain the public speaker %s gate", async gate => {
  const session = h.state.session[0];
  if (gate === "window") session.startTime = session.endTime = new Date("2027-01-01");
  if (gate === "membership") session.eventId = "event-b";
  if (gate === "profile") session.speakerName = null;
  expect(await readers.listPullQuotesForEvent(db, publicQuery)).toEqual({ rows: [], nextCursor: null });
});
it.each([
  { kind: "testimonial", read: readers.listTestimonialsForEvent, model: "eventTestimonial", id: "tm-event-a-APPROVED-yes",
    keys: "id eventId authorName authorRole authorTitle avatarUrl quote rating mediaUrl mediaType isHighlighted",
    privateKeys: ["status", "consentedAt", "createdAt", "updatedAt", "source", "orderIndex", "captionsUrl", "mediaPosterUrl"] },
  { kind: "quote", read: readers.listPullQuotesForEvent, model: "sessionPullQuote", id: "pq-event-a-PUBLISHED",
    keys: "id quoteText speakerName sessionId",
    privateKeys: ["status", "createdAt", "updatedAt", "source", "sourceExcerpt", "displayOrder", "publishedAt"] },
])("shapes exact public $kind keys and retains private pagination and moderation fields", async ({ read, model, id, keys, privateKeys }) => {
  const original = h.state[model].find(r => r.id === id)!;
  h.state[model].push({ ...original, id: "zz-copy" });
  const first = await read(db, publicQuery);
  expect(first.rows.map(r => r.id)).toEqual(["zz-copy"]);
  expect(Object.keys(first.rows[0]).sort()).toEqual(keys.split(" ").sort());
  const { decodeKeysetCursor } = await import("@/lib/list-pagination");
  expect(decodeKeysetCursor(first.nextCursor)).toEqual({ id: "zz-copy", v: (original.createdAt as Date).toISOString() });
  const second = await read(db, { ...publicQuery, cursor: decodeKeysetCursor(first.nextCursor) });
  expect(second.rows.map(r => r.id)).toEqual([id]);
  expect(Object.keys(second.rows[0]).sort()).toEqual(keys.split(" ").sort());
  expect(second.nextCursor).toBeNull();
  const queue = await read(db, { ...publicQuery, view: "moderation" });
  expect(queue.rows[0]).toMatchObject(Object.fromEntries(privateKeys.map(key => [key, original[key]])));
});
