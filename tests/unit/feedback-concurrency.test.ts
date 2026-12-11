/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { createFeedbackHarness, type FixtureRow } from "../fixtures/mcp-feedback-fixture";
import { setEventReviewStatus, toggleEventReviewHighlight } from "@/app/(admin)/organizer/events/[slug]/reviews/actions";
import { setConferenceReviewStatus, setTestimonialStatus, toggleConferenceReviewHighlight, toggleTestimonialHighlight } from "@/app/(admin)/organizer/reviews/actions";
import { PATCH } from "@/app/api/admin/reviews/[id]/route";
const mocks = vi.hoisted(() => ({ client: undefined as unknown, revalidate: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma() { return mocks.client; } }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/event-permission", () => ({ requireEventPermission: vi.fn(), requireSiteAdmin: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireAdminApi: vi.fn().mockResolvedValue(null) }));
beforeEach(() => mocks.revalidate.mockReset());
const actions = [
  { name: "event status", model: "eventReview", highlight: false, call: (id: string) => setEventReviewStatus(id, "REJECTED", "event-a") },
  { name: "conference status", model: "eventReview", highlight: false, call: (id: string) => setConferenceReviewStatus(id, "REJECTED") },
  { name: "testimonial status", model: "eventTestimonial", highlight: false, call: (id: string) => setTestimonialStatus(id, "REJECTED") },
  { name: "event highlight", model: "eventReview", highlight: true, call: (id: string) => toggleEventReviewHighlight(id, "event-a", true) },
  { name: "conference highlight", model: "eventReview", highlight: true, call: (id: string) => toggleConferenceReviewHighlight(id, true) },
  { name: "testimonial highlight", model: "eventTestimonial", highlight: true, call: (id: string) => toggleTestimonialHighlight(id, true) },
] as const;
it.each(actions)("$name rejects a competing commit at the no-change read before client success or invalidation", async ({ model, highlight, call }) => {
  const h = createFeedbackHarness();
  const db = h.database() as unknown as PrismaClient;
  mocks.client = db;
  const row = h.state[model].find(r => r.status === "REJECTED")!;
  const transaction = db.$transaction.bind(db);
  db.$transaction = (async (run: (tx: unknown) => Promise<unknown>) => {
    // A competing toggle already stored this request's target after its outer read.
    if (highlight) row.isHighlighted = true;
    return transaction(async tx => {
      const delegate = tx[model] as unknown as { findFirst(args: FixtureRow): Promise<FixtureRow | null> };
      const find = delegate.findFirst.bind(delegate);
      vi.spyOn(delegate, "findFirst").mockImplementationOnce(async args => {
        const snapshot = await find(args);
        Object.assign(row, highlight ? { isHighlighted: false } : { status: "APPROVED" });
        return snapshot;
      });
      return run(tx);
    });
  }) as typeof db.$transaction;
  const updateClient = vi.fn();
  await expect(call(row.id as string).then(updateClient)).rejects.toMatchObject({ code: "ERR_API_006" });
  expect(updateClient).not.toHaveBeenCalled();
  expect(mocks.revalidate).not.toHaveBeenCalled();
});
it.each([{ status: "REJECTED" }, { isHighlighted: false }] as const)("PATCH refuses stale no-change success for %j", async patch => {
  const h = createFeedbackHarness();
  const db = h.database() as unknown as PrismaClient;
  mocks.client = db;
  const row = h.state.sessionReview.find(r => r.status === "REJECTED")!;
  const transaction = db.$transaction.bind(db);
  db.$transaction = (async (run: (tx: unknown) => Promise<unknown>) => transaction(async tx => {
    const delegate = tx.sessionReview as unknown as { findFirst(args: FixtureRow): Promise<FixtureRow | null> };
    const find = delegate.findFirst.bind(delegate);
    vi.spyOn(delegate, "findFirst").mockImplementationOnce(async args => {
      const snapshot = await find(args);
      Object.assign(row, "status" in patch ? { status: "APPROVED" } : { isHighlighted: true });
      return snapshot;
    });
    return run(tx);
  })) as typeof db.$transaction;
  const response = await PATCH(new NextRequest("http://localhost/api/admin/reviews/fixture", {
    method: "PATCH", body: JSON.stringify(patch),
  }), { params: Promise.resolve({ id: row.id as string }) });
  expect(response.ok).toBe(false);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ code: "ERR_API_006", error: "Request conflicts with current resource state" });
  expect(mocks.revalidate).not.toHaveBeenCalled();
});
