/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import { setEventReviewStatus, toggleEventReviewHighlight } from "@/app/(admin)/organizer/events/[slug]/reviews/actions";
import { setConferenceReviewStatus, setTestimonialStatus, toggleConferenceReviewHighlight, toggleTestimonialHighlight } from "@/app/(admin)/organizer/reviews/actions";
import { PATCH } from "@/app/api/admin/reviews/[id]/route";
import { moderateEventReview, moderateTestimonial, revalidateFeedback } from "@/lib/feedback-moderation";
const state = vi.hoisted(() => ({ client: undefined as unknown, revalidate: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
vi.mock("@/lib/event-permission", () => ({ requireEventPermission: vi.fn(), requireSiteAdmin: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireAdminApi: vi.fn().mockResolvedValue(null) }));
const doors = ["event", "conference", "testimonial", "api"] as const;
const cases = doors.flatMap(door => [false, true].map(highlight => ({ door, highlight })));
describeWithPostgres("feedback no-change concurrency (#176)", getDb => {
  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      name: "Feedback proof", slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    const session = await db.session.create({ data: { eventId: event.id, title: "Proof", startTime: new Date(), endTime: new Date() } });
    const review = await db.eventReview.create({ data: { eventId: event.id, rating: 4, status: "REJECTED" } });
    const testimonial = await db.eventTestimonial.create({ data: { eventId: event.id, authorName: "Fixture", quote: "Fixture", status: "REJECTED" } });
    const sessionReview = await db.sessionReview.create({ data: { sessionId: session.id, rating: 4, status: "REJECTED" } });
    state.revalidate.mockReset();
    state.client = db;
    return { db, event, review, testimonial, sessionReview };
  }
  it.each(cases)("$door highlight=$highlight rejects a real competing commit before client success", async ({ door, highlight }) => {
    const { db, event, review, testimonial, sessionReview } = await fixture();
    const competitor = getDb().newClient();
    const target = door === "api" ? sessionReview : door === "testimonial" ? testimonial : review;
    const model = door === "api" ? "SessionReview" : door === "testimonial" ? "EventTestimonial" : "EventReview";
    const patch = highlight ? { isHighlighted: false } : { status: "REJECTED" as const };
    async function competingWrite(data: { isHighlighted: boolean } | { status: "APPROVED" }) {
      if (door === "api") await competitor.sessionReview.update({ where: { id: target.id }, data });
      else if (door === "testimonial") await competitor.eventTestimonial.update({ where: { id: target.id }, data });
      else await competitor.eventReview.update({ where: { id: target.id }, data });
    }
    if (highlight && door !== "api") await competingWrite({ isHighlighted: true });
    let raced = false;
    state.client = db.$extends({ query: { $allModels: { async $allOperations({ model: queried, operation, args, query }) {
      const row = await query(args);
      if ((operation !== "findFirst" && operation !== "findUnique") || queried !== model) return row;
      if (args.select && "status" in args.select && !raced) {
        raced = true;
        // Another connection commits after the moderation snapshot, before its no-change branch.
        await competingWrite(highlight ? { isHighlighted: true } : { status: "APPROVED" });
      } else if (highlight && door !== "api" && !raced) {
        // A competing toggle commits our target before moderation starts.
        await competingWrite({ isHighlighted: false });
      }
      return row;
    } } } });
    const updateClient = vi.fn();
    try {
      if (door === "api") {
        const response = await PATCH(new NextRequest("http://localhost/api/admin/reviews/fixture", {
          method: "PATCH", body: JSON.stringify(patch),
        }), { params: Promise.resolve({ id: target.id }) });
        if (response.ok) updateClient();
        expect.soft(response.status).toBe(409);
        expect.soft(await response.json()).toEqual({ code: "ERR_API_006", error: "Request conflicts with current resource state" });
      } else {
        const call = door === "event"
          ? () => highlight ? toggleEventReviewHighlight(target.id, event.slug, false) : setEventReviewStatus(target.id, "REJECTED", event.slug)
          : door === "conference"
            ? () => highlight ? toggleConferenceReviewHighlight(target.id, false) : setConferenceReviewStatus(target.id, "REJECTED")
            : () => highlight ? toggleTestimonialHighlight(target.id, false) : setTestimonialStatus(target.id, "REJECTED");
        await expect.soft(call().then(updateClient)).rejects.toMatchObject({ code: "ERR_API_006" });
      }
      expect(raced).toBe(true);
      expect.soft(updateClient).not.toHaveBeenCalled();
      expect.soft(state.revalidate).not.toHaveBeenCalled();
      const persisted = door === "api" ? await db.sessionReview.findUniqueOrThrow({ where: { id: target.id } })
        : door === "testimonial" ? await db.eventTestimonial.findUniqueOrThrow({ where: { id: target.id } })
          : await db.eventReview.findUniqueOrThrow({ where: { id: target.id } });
      expect(persisted).toMatchObject(highlight ? { isHighlighted: true } : { status: "APPROVED" });
      expect(await db.auditLog.count({ where: { entityId: target.id } })).toBe(0);
    } finally { await competitor.$disconnect(); }
  });
  it.each(["event", "conference", "testimonial"].flatMap(door => [false, true].map(initial => ({ door, initial }))))(
    "$door highlight from $initial preserves committed results through revalidation failure and retry", async ({ door, initial }) => {
      const { db, event, review, testimonial } = await fixture();
      const id = door === "testimonial" ? testimonial.id : review.id;
      const read = () => door === "testimonial" ? db.eventTestimonial.findUniqueOrThrow({ where: { id } }) : db.eventReview.findUniqueOrThrow({ where: { id } });
      const call = (value: boolean) => door === "event" ? toggleEventReviewHighlight(id, event.slug, value)
        : door === "conference" ? toggleConferenceReviewHighlight(id, value) : toggleTestimonialHighlight(id, value);
      expect(await call(initial)).toEqual({ committed: true, isHighlighted: initial, warning: undefined });
      expect((await read()).isHighlighted).toBe(initial);
      state.revalidate.mockImplementationOnce(() => { throw new Error("Revalidation failed"); });
      expect(await call(!initial)).toEqual({ committed: true, isHighlighted: !initial, warning: "Highlight saved, but pages could not refresh." });
      expect((await read()).isHighlighted).toBe(!initial);
      state.revalidate.mockClear();
      expect(await call(!initial)).toEqual({ committed: true, isHighlighted: !initial, warning: undefined });
      expect((await read()).isHighlighted).toBe(!initial);
      expect(state.revalidate).toHaveBeenCalled();
      state.revalidate.mockClear();
      state.client = db.$extends({ query: { $allModels: { async updateMany({ args, query }) {
        await query(args);
        throw new Error("Write transaction failed");
      } } } });
      await expect(call(initial)).rejects.toThrow("Write transaction failed");
      expect((await read()).isHighlighted).toBe(!initial);
      expect(state.revalidate).not.toHaveBeenCalled();
      expect(await db.auditLog.count({ where: { entityId: id } })).toBe(0);
    },
  );
  it.each(["event", "testimonial"] as const)("%s preserves idempotent status and highlight retry invalidation", async model => {
    const { db, event, review, testimonial } = await fixture();
    const id = model === "event" ? review.id : testimonial.id;
    const moderate = model === "event" ? moderateEventReview : moderateTestimonial;
    for (const patch of [{ status: "APPROVED" as const }, { isHighlighted: true }]) {
      const commit = () => db.$transaction(async tx => moderate(tx, event.id, id, patch, null, { kind: "organizer" }));
      const first = await commit();
      state.revalidate.mockImplementationOnce(() => { throw new Error("Revalidation failed"); });
      expect(() => revalidateFeedback(first)).toThrow("Revalidation failed");
      state.revalidate.mockReset();
      const retry = await commit();
      expect(retry).toMatchObject({ code: "no_change", applied: false, row: patch, paths: first.paths });
      revalidateFeedback(retry);
      expect(state.revalidate.mock.calls).toEqual(first.paths.map(path => [path]));
      const persisted = model === "event" ? await db.eventReview.findUniqueOrThrow({ where: { id } })
        : await db.eventTestimonial.findUniqueOrThrow({ where: { id } });
      expect(persisted).toMatchObject(patch);
      expect(await db.auditLog.count({ where: { entityId: id } })).toBe(0);
    }
  });
}, { runChild: createSetsidPostgresRunner() });
