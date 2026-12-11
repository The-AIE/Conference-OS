/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  createSetsidPostgresRunner,
  describeWithPostgres,
} from "../helpers/postgres-harness";
const state = vi.hoisted(() => ({
  client: undefined as unknown,
  revalidate: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return state.client;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
import { handleMcpRequest } from "@/lib/mcp-server";
async function call(
  eventId: string,
  name: string,
  args: Record<string, unknown>,
  role: "event_admin" | null = "event_admin",
) {
  return handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    },
    { keyId: "synthetic-principal", eventId, role, scopes: ["mcp"] },
  );
}
function decoded(response: Awaited<ReturnType<typeof call>>) {
  expect(response.error).toBeUndefined();
  return JSON.parse(
    (response.result as { content: { text: string }[] }).content[0].text,
  );
}
describeWithPostgres(
  "feedback dispatcher and atomic PostgreSQL moderation (#176)",
  (getDb) => {
    async function fixture() {
      const db = getDb().client;
      const event = await db.event.create({
        data: {
          name: "Synthetic feedback event",
          slug: randomUUID(),
          startDate: new Date(),
          endDate: new Date(),
          status: "COMPLETED",
          visibility: "PUBLIC",
          scheduleStatus: "PUBLISHED",
        },
      });
      const session = await db.session.create({
        data: {
          eventId: event.id,
          title: "Synthetic session",
          startTime: new Date(),
          endTime: new Date(),
          isPublished: true,
        },
      });
      const sessionReview = await db.sessionReview.create({
        data: {
          sessionId: session.id,
          rating: 4,
          status: "PENDING",
          comment: "private narrative",
        },
      });
      const eventReview = await db.eventReview.create({
        data: {
          eventId: event.id,
          rating: 4,
          status: "PENDING",
          comment: "private narrative",
        },
      });
      const testimonial = await db.eventTestimonial.create({
        data: {
          eventId: event.id,
          authorName: "Private synthetic author",
          quote: "private narrative",
          status: "APPROVED",
          consentedAt: null,
        },
      });
      const quote = await db.sessionPullQuote.create({
        data: {
          eventId: event.id,
          sessionId: session.id,
          quoteText: "private narrative",
          sourceExcerpt: "private excerpt",
        },
      });
      state.client = db;
      state.revalidate.mockReset();
      return { db, event, sessionReview, eventReview, testimonial, quote };
    }
    for (const kind of [
      "session_review",
      "event_review",
      "testimonial",
    ] as const) {
      it(`${kind} persists the write and exactly one minimal audit, but rolls both back on audit failure`, async () => {
        const f = await fixture(),
          { db, event } = f;
        const row =
          kind === "session_review"
            ? f.sessionReview
            : kind === "event_review"
              ? f.eventReview
              : f.testimonial;
        const read = () =>
          kind === "session_review"
            ? db.sessionReview.findUnique({ where: { id: row.id } })
            : kind === "event_review"
              ? db.eventReview.findUnique({ where: { id: row.id } })
              : db.eventTestimonial.findUnique({ where: { id: row.id } });
        const args = {
          [kind === "testimonial" ? "testimonialId" : "reviewId"]: row.id,
          isHighlighted: true,
          expectedStatus: row.status,
          expectedIsHighlighted: false,
        };
        const auditCount = await db.auditLog.count();
        expect(
          decoded(await call(event.id, `moderate_${kind}`, args)).code,
        ).toBe("preview");
        expect(await read()).toEqual(row);
        expect(await db.auditLog.count()).toBe(auditCount);
        let writes = 0;
        const changed = async ({
          args,
          query,
        }: {
          args: unknown;
          query: (args: never) => Promise<unknown>;
        }) => {
          const result = await query(args as never);
          writes++;
          return result;
        };
        state.client = db.$extends({
          query: {
            sessionReview: { updateMany: changed },
            eventReview: { updateMany: changed },
            eventTestimonial: { updateMany: changed },
            auditLog: {
              async create() {
                throw new Error(
                  "synthetic audit failure with private narrative",
                );
              },
            },
          },
        });
        expect(
          (await call(event.id, `moderate_${kind}`, { ...args, confirm: true }))
            .error?.message,
        ).toBe("feedback_error: Feedback operation failed");
        expect(writes).toBe(1);
        expect(await read()).toEqual(row);
        expect(await db.auditLog.count()).toBe(auditCount);
        expect(state.revalidate).not.toHaveBeenCalled();
        state.client = db;
        expect(
          decoded(
            await call(event.id, `moderate_${kind}`, {
              ...args,
              confirm: true,
            }),
          ).code,
        ).toBe("applied");
        expect((await read())?.isHighlighted).toBe(true);
        const audits = await db.auditLog.findMany({
          where: { entityId: row.id, action: `mcp.${kind}.moderate` },
        });
        expect(audits).toHaveLength(1);
        expect(audits[0].diff).toEqual({
          before: { isHighlighted: false },
          after: { isHighlighted: true },
          principalType: "API_KEY",
        });
        state.revalidate.mockClear();
        expect(
          decoded(
            await call(event.id, `moderate_${kind}`, {
              ...args,
              confirm: true,
            }),
          ).code,
        ).toBe("conflict");
        expect(
          decoded(
            await call(event.id, `moderate_${kind}`, {
              ...args,
              expectedIsHighlighted: true,
              confirm: true,
            }),
          ).code,
        ).toBe("no_change");
        expect(await db.auditLog.count()).toBe(auditCount + 1);
        expect(state.revalidate).not.toHaveBeenCalled();
      });
    }
    it("does not disclose nonpublic rows, names, cursor subjects or excerpts to role-less keys", async () => {
      const { db, event, sessionReview, eventReview, testimonial, quote } =
        await fixture();
      for (const name of [
        "list_session_reviews",
        "list_event_reviews",
        "list_testimonials",
        "list_pull_quotes",
      ]) {
        expect(decoded(await call(event.id, name, {}, null))).toEqual({
          items: [],
          nextCursor: null,
        });
        expect(
          (await call(event.id, name + "_for_moderation", {}, null)).error
            ?.code,
        ).toBe(-32003);
        const queue = decoded(
          await call(event.id, name + "_for_moderation", {}),
        );
        expect(queue.items).toHaveLength(1);
      }
      await db.sessionReview.update({
        where: { id: sessionReview.id },
        data: { status: "APPROVED" },
      });
      await db.eventReview.update({
        where: { id: eventReview.id },
        data: { status: "APPROVED" },
      });
      await db.eventTestimonial.update({
        where: { id: testimonial.id },
        data: { consentedAt: new Date() },
      });
      await db.sessionPullQuote.update({
        where: { id: quote.id },
        data: { status: "PUBLISHED" },
      });
      for (const name of [
        "list_session_reviews",
        "list_event_reviews",
        "list_testimonials",
        "list_pull_quotes",
      ])
        expect(
          decoded(await call(event.id, name, {}, null)).items,
        ).toHaveLength(1);
      for (const audit of await db.auditLog.findMany({
        where: { action: "MCP_TOOL_CALL" },
      }))
        expect(audit.diff).toEqual({ principalType: "API_KEY" });
    });
  },
  { runChild: createSetsidPostgresRunner() },
);
