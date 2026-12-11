/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import { listSessionReviewsForEvent, listPullQuotesForEvent, listTestimonialsForEvent } from "@/lib/feedback-queries";
import { decodeKeysetCursor } from "@/lib/list-pagination";
const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
describeWithPostgres("feedback public visibility (#176)", getDb => {
  async function fixture() {
    const db = getDb().client;
    state.client = db;
    const event = await db.event.create({ data: { name: "Feedback visibility", slug: randomUUID(),
      status: "COMPLETED", visibility: "PUBLIC", scheduleStatus: "PUBLISHED",
      startDate: new Date("2026-09-01"), endDate: new Date("2026-09-02") } });
    const session = await db.session.create({ data: { eventId: event.id, title: "Published talk", isPublished: true,
      speakerName: "Fixture Speaker", startTime: new Date("2026-09-01T12:00:00Z"), endTime: new Date("2026-09-01T13:00:00Z") } });
    const review = await db.sessionReview.create({ data: { sessionId: session.id, rating: 4, status: "APPROVED" } });
    const quote = await db.sessionPullQuote.create({ data: { eventId: event.id, sessionId: session.id,
      quoteText: "Fixture quote", status: "PUBLISHED", source: "MANUAL" } });
    return { db, event, session, review, quote, q: { eventId: event.id, view: "public" as const, cursor: null, pageSize: 1 } };
  }
  it.each(["session", "schedule"])("keeps unpublished %s reviews private and available for moderation", async gate => {
    const { db, event, session, review, q } = await fixture();
    expect((await listSessionReviewsForEvent(db, q)).rows.map(r => r.id)).toEqual([review.id]);
    if (gate === "session") await db.session.update({ where: { id: session.id }, data: { isPublished: false } });
    else await db.event.update({ where: { id: event.id }, data: { scheduleStatus: "DRAFT" } });
    expect(await listSessionReviewsForEvent(db, q)).toEqual({ rows: [], nextCursor: null });
    expect((await listSessionReviewsForEvent(db, { ...q, view: "moderation" })).rows).toMatchObject([{ id: review.id, status: "APPROVED" }]);
  });
  it.each(["window", "membership", "profile"])("applies the %s gate to completed-event quotes", async gate => {
    const { db, session, quote, q } = await fixture();
    expect((await listPullQuotesForEvent(db, q)).rows.map(r => r.id)).toEqual([quote.id]);
    const other = gate === "membership" ? await fixture() : null;
    await db.session.update({ where: { id: session.id }, data: gate === "window"
      ? { startTime: new Date("2027-01-01"), endTime: new Date("2027-01-02") }
      : gate === "profile" ? { speakerName: null } : { eventId: other!.event.id } });
    expect(await listPullQuotesForEvent(db, q)).toEqual({ rows: [], nextCursor: null });
  });
  it("returns exact public DTOs while retaining private cursor and moderation metadata", async () => {
    const { db, event, q } = await fixture();
    const testimonial = { eventId: event.id, authorName: "Fixture", quote: "Fixture", status: "APPROVED" as const,
      consentedAt: new Date("2026-09-01"), createdAt: new Date("2026-09-01") };
    const ids = [randomUUID(), randomUUID()].sort().reverse();
    await db.eventTestimonial.createMany({ data: ids.map(id => ({ ...testimonial, id })) });
    const first = await listTestimonialsForEvent(db, q);
    expect(first.rows.map(r => r.id)).toEqual([ids[0]]);
    expect(Object.keys(first.rows[0]).sort()).toEqual("id eventId authorName authorRole authorTitle avatarUrl quote rating mediaUrl mediaType isHighlighted".split(" ").sort());
    expect(decodeKeysetCursor(first.nextCursor)).toEqual({ id: ids[0], v: testimonial.createdAt.toISOString() });
    const second = await listTestimonialsForEvent(db, { ...q, cursor: decodeKeysetCursor(first.nextCursor) });
    expect(second.rows.map(r => r.id)).toEqual([ids[1]]);
    expect(second.nextCursor).toBeNull();
    const privatePage = await listTestimonialsForEvent(db, { ...q, view: "moderation" });
    expect(privatePage.rows[0]).toMatchObject(testimonial);
    const quotes = await listPullQuotesForEvent(db, q);
    expect(Object.keys(quotes.rows[0]).sort()).toEqual(["id", "quoteText", "sessionId", "speakerName"]);
    const privateQuotes = await listPullQuotesForEvent(db, { ...q, view: "moderation" });
    expect(privateQuotes.rows[0]).toMatchObject({ status: "PUBLISHED", createdAt: expect.any(Date), sourceExcerpt: null });
  });
}, { runChild: createSetsidPostgresRunner() });
