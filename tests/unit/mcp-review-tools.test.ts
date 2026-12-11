/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  client: undefined as unknown,
  revalidate: vi.fn(),
  guard: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return mocks.client;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: mocks.guard,
  requireSiteAdmin: mocks.guard,
}));
vi.mock("@/lib/auth", () => ({
  requireAdminApi: mocks.guard,
  getCurrentSubject: vi.fn(),
}));
import { handleMcpRequest } from "@/lib/mcp-server";

it("advertises only fixed public feedback views to a role-less principal", async () => {
  const response = await handleMcpRequest(
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    {
      keyId: "synthetic-key",
      eventId: "event-a",
      scopes: ["mcp"],
      role: null,
    },
  );
  const names = (response.result as { tools: { name: string }[] }).tools.map(
    (t) => t.name,
  );
  for (const model of [
    "session_reviews",
    "event_reviews",
    "testimonials",
    "pull_quotes",
  ]) {
    expect(names).toContain(`list_${model}`);
    expect(names).not.toContain(`list_${model}_for_moderation`);
  }
});

it("rejects every protected feedback descriptor before any database work", async () => {
  for (const role of [null, "speaker_admin"] as const) {
    for (const name of [
      "list_session_reviews_for_moderation",
      "list_event_reviews_for_moderation",
      "list_testimonials_for_moderation",
      "list_pull_quotes_for_moderation",
      "moderate_session_review",
      "moderate_event_review",
      "moderate_testimonial",
    ]) {
      const response = await handleMcpRequest(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: {} },
        },
        { keyId: "synthetic-key", eventId: "event-a", scopes: ["mcp"], role },
      );
      expect(response.error?.code).toBe(-32003);
    }
  }
});

import {
  createFeedbackHarness,
  feedbackFixtureState,
  feedbackStrings,
  MCP_FEEDBACK_SERIALIZED_KEYS,
  MCP_FEEDBACK_INTERNAL_FIELDS,
  MCP_FEEDBACK_DERIVED_FIELDS,
  type FeedbackModel,
  type FixtureRow,
} from "../fixtures/mcp-feedback-fixture";
import { encodeKeysetCursor, decodeKeysetCursor } from "@/lib/list-pagination";
import { loadPublicEventReviewSocialProof } from "@/lib/event-reviews-data";
import { loadEventApprovedTestimonials } from "@/lib/testimonials";
import * as readers from "@/lib/feedback-queries";
import * as auditHelpers from "@/lib/mcp-tools/_shared";
import * as eventActions from "@/app/(admin)/organizer/events/[slug]/reviews/actions";
import * as globalActions from "@/app/(admin)/organizer/reviews/actions";
import { PATCH } from "@/app/api/admin/reviews/[id]/route";
import { NextRequest } from "next/server";
import type { McpAuthContext } from "@/lib/mcp-acl";
const h = createFeedbackHarness();
beforeEach(() => {
  vi.clearAllMocks();
  mocks.guard.mockResolvedValue(undefined);
  h.state = feedbackFixtureState() as unknown as Record<string, FixtureRow[]>;
  h.auditFailure = h.writeFailure = h.inTransaction = false;
  h.race = undefined;
  h.writes = 0;
  mocks.client = h.database();
});
const families = [
  {
    model: "sessionReview",
    list: "list_session_reviews",
    mutation: "moderate_session_review",
    idKey: "reviewId",
    reader: "listSessionReviewsForEvent",
    publicSelect: "SESSION_REVIEW_PUBLIC_SELECT",
    select: "SESSION_REVIEW_FEEDBACK_SELECT",
  },
  {
    model: "eventReview",
    list: "list_event_reviews",
    mutation: "moderate_event_review",
    idKey: "reviewId",
    reader: "listEventReviewsForEvent",
    publicSelect: "EVENT_REVIEW_PUBLIC_SELECT",
    select: "EVENT_REVIEW_FEEDBACK_SELECT",
  },
  {
    model: "eventTestimonial",
    list: "list_testimonials",
    mutation: "moderate_testimonial",
    idKey: "testimonialId",
    reader: "listTestimonialsForEvent",
    publicSelect: "TESTIMONIAL_PUBLIC_SELECT",
    select: "TESTIMONIAL_FEEDBACK_SELECT",
  },
  {
    model: "sessionPullQuote",
    list: "list_pull_quotes",
    mutation: "",
    idKey: "",
    reader: "listPullQuotesForEvent",
    publicSelect: "PULL_QUOTE_PUBLIC_SELECT",
    select: "PULL_QUOTE_FEEDBACK_SELECT",
  },
] as const;
const admin: McpAuthContext = {
  keyId: "synthetic-key",
  eventId: "event-a",
  scopes: ["mcp"],
  role: "event_admin",
};
async function call(name: string, args: FixtureRow = {}, ctx = admin) {
  return handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    },
    ctx,
  );
}
function decoded(response: Awaited<ReturnType<typeof call>>) {
  expect(response.error).toBeUndefined();
  return JSON.parse(
    (response.result as { content: { text: string }[] }).content[0].text,
  ) as {
    items: FixtureRow[];
    nextCursor: string | null;
    row: FixtureRow;
    applied: boolean;
    code: string;
  };
}
function eligible(model: FeedbackModel, row: FixtureRow) {
  return (
    (model === "sessionPullQuote"
      ? row.status === "PUBLISHED"
      : row.status === "APPROVED") &&
    (model !== "eventTestimonial" || row.consentedAt !== null)
  );
}
function inEvent(row: FixtureRow, eventId = "event-a") {
  return (
    (row.eventId ??
      h.state.session.find((s) => s.id === row.sessionId)?.eventId) === eventId
  );
}
function exactKeys(
  model: FeedbackModel,
  row: FixtureRow,
  view: "public" | "moderation",
) {
  const schema = MCP_FEEDBACK_SERIALIZED_KEYS[model][view];
  expect(Object.keys(row).sort()).toEqual(schema.map((x) => x.key).sort());
  for (const field of schema) {
    if (!field.nullable) expect(row[field.key], field.key).not.toBeNull();
    expect(row[field.key], field.key).not.toBeUndefined();
    const value = row[field.key];
    if (value === null) continue;
    if (
      ["rating", "npsScore", "orderIndex", "displayOrder"].includes(field.key)
    )
      expect(Number.isInteger(value)).toBe(true);
    else if (field.key === "isHighlighted")
      expect(typeof value).toBe("boolean");
    else if (
      ["comment", "quote", "quoteText", "sourceExcerpt"].includes(field.key)
    )
      expect(value).toEqual({
        untrustedContent: {
          value: expect.any(String),
          truncated: expect.any(Boolean),
        },
      });
    else expect(typeof value).toBe("string");
  }
}
for (const family of families) {
  it(`${family.list} enforces fixed disclosure for every role, status, scope and exact projection`, async () => {
    for (const role of [
      null,
      "speaker_admin",
      "event_admin",
      "cos_admin",
    ] as const)
      for (const scoped of [true, false]) {
        const ctx = { ...admin, role, eventId: scoped ? "event-a" : null };
        for (const status of [
          undefined,
          ...new Set(h.state[family.model].map((r) => r.status)),
        ]) {
          const args = {
            ...(scoped ? {} : { eventId: "event-a" }),
            ...(status ? { status } : {}),
          };
          const result = decoded(await call(family.list, args, ctx));
          const expected = h.state[family.model]
            .filter(
              (r) =>
                inEvent(r) &&
                eligible(family.model, r) &&
                (!status || r.status === status),
            )
            .map((r) => r.id)
            .sort()
            .reverse();
          expect(result.items.map((r) => r.id)).toEqual(expected);
          for (const row of result.items)
            exactKeys(family.model, row, "public");
          expect(result.nextCursor).toBeNull();
          for (const hidden of h.state[family.model].filter(
            (r) => !inEvent(r) || !eligible(family.model, r),
          )) {
            for (const key of [
              "id",
              "attendeeName",
              "authorName",
              "speakerName",
              "comment",
              "quote",
              "quoteText",
              "sourceExcerpt",
            ]) {
              if (typeof hidden[key] === "string")
                expect(JSON.stringify(result)).not.toContain(hidden[key]);
            }
          }
          expect(JSON.stringify(result)).not.toMatch(
            /private-|consentedAt|sourceExcerpt|captionsUrl|registrationId|clerkUserId|smsMessageId/,
          );
        }
      }
    for (const ctx of [
      admin,
      { ...admin, role: "cos_admin" as const },
      {
        ...admin,
        principalType: "CLERK" as const,
        clerkUserId: "synthetic-admin",
      },
    ]) {
      const result = decoded(
        await call(`${family.list}_for_moderation`, {}, ctx),
      );
      expect(result.items.map((r) => r.id)).toEqual(
        h.state[family.model]
          .filter((r) => inEvent(r))
          .map((r) => r.id)
          .sort()
          .reverse(),
      );
      for (const row of result.items)
        exactKeys(family.model, row, "moderation");
    }
  });
  it(`${family.list} rejects disclosure switches and invalid primitives without audit`, async () => {
    for (const name of [family.list, `${family.list}_for_moderation`])
      for (const args of [
        { view: "moderation" },
        { audience: "admin" },
        { includePrivate: true },
        { includeUnconsented: true },
        { pageSize: 0 },
        { pageSize: 101 },
        { pageSize: 1.5 },
        { pageSize: "2" },
        { pageSize: null },
        { status: "bogus" },
        { status: [] },
        { status: null },
        { cursor: "" },
        { cursor: "bad" },
        { cursor: 42 },
        { cursor: encodeKeysetCursor({ id: "x", v: "2026-01-01" }) },
        { cursor: "x".repeat(513) },
      ]) {
        const response = await call(name, args);
        expect(response.error).toEqual({
          code: -32000,
          message: "validation_error: Invalid feedback arguments",
        });
      }
    expect(h.state.auditLog).toEqual([]);
    expect(h.writes).toBe(0);
  });
  it(`${family.list} applies event access and eligibility before pagination and copied cursor positions`, async () => {
    const rows = h.state[family.model];
    const positive = rows.find((r) => inEvent(r) && eligible(family.model, r))!;
    for (let i = 0; i < 5; i++) rows.push({ ...positive, id: `eligible-${i}` });
    let next: string | null = null;
    const seen: unknown[] = [];
    do {
      const result = decoded(
        await call(
          family.list,
          { pageSize: 2, ...(next ? { cursor: next } : {}) },
          { ...admin, role: null },
        ),
      );
      seen.push(...result.items.map((r) => r.id));
      next = result.nextCursor;
      if (next) {
        expect(result.items).toHaveLength(2);
        expect(decodeKeysetCursor(next)?.id).toBe(result.items.at(-1)?.id);
      }
    } while (next);
    expect(seen).toEqual(
      rows
        .filter((r) => inEvent(r) && eligible(family.model, r))
        .map((r) => r.id)
        .sort()
        .reverse(),
    );
    for (const source of rows.filter(
      (r) => !inEvent(r) || !eligible(family.model, r),
    )) {
      const result = decoded(
        await call(family.list, {
          cursor: encodeKeysetCursor({
            id: source.id as string,
            v: (source.createdAt as Date).toISOString(),
          }),
          pageSize: 2,
        }),
      );
      expect(
        result.items.every((r) =>
          rows.some(
            (x) => x.id === r.id && inEvent(x) && eligible(family.model, x),
          ),
        ),
      ).toBe(true);
    }
    for (const visibility of ["PRIVATE", "UNLISTED", "PASSWORD"]) {
      h.state.event[0].visibility = visibility;
      expect(decoded(await call(family.list)).items).toEqual([]);
    }
    h.state.event[0].visibility = "PUBLIC";
    h.state.event[0].status = "DRAFT";
    expect(decoded(await call(family.list)).items).toEqual([]);
    h.state.event[0].status = "COMPLETED";
    h.state.event[0].visibility = null;
    expect(decoded(await call(family.list)).items.length).toBeGreaterThan(0);
    if (["sessionReview", "sessionPullQuote"].includes(family.model))
      for (const name of [family.list, `${family.list}_for_moderation`])
        expect(
          decoded(await call(name, { sessionId: "session-event-b" })),
        ).toEqual({ items: [], nextCursor: null });
  });
  it(`${family.list} uses one reader and selects only documented internal fields`, async () => {
    const spy = vi.spyOn(readers, family.reader);
    for (const view of ["public", "moderation"] as const) {
      spy.mockClear();
      await call(
        family.list + (view === "moderation" ? "_for_moderation" : ""),
      );
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1]).toMatchObject({ eventId: "event-a", view });
      const emitted = MCP_FEEDBACK_SERIALIZED_KEYS[family.model][view].map(
        (r) => r.key,
      );
      const derived: string[] = MCP_FEEDBACK_DERIVED_FIELDS[family.model][view];
      const extra = MCP_FEEDBACK_INTERNAL_FIELDS[family.model][view];
      expect(
        Object.keys(
          readers[view === "public" ? family.publicSelect : family.select],
        ).sort(),
      ).toEqual(
        [...emitted.filter((k) => !derived.includes(k)), ...extra].sort(),
      );
    }
    spy.mockRestore();
    expect(h.state.auditLog).toHaveLength(2);
    for (const audit of h.state.auditLog)
      expect(audit.diff).toEqual({ principalType: "API_KEY" });
  });
  it(`${family.list} wraps raw instruction-like narrative and keeps stored values`, async () => {
    const field =
      family.model === "eventTestimonial"
        ? "quote"
        : family.model === "sessionPullQuote"
          ? "quoteText"
          : "comment";
    const name =
      family.model === "eventTestimonial"
        ? "authorName"
        : family.model === "sessionPullQuote"
          ? "speakerName"
          : "attendeeName";
    for (const text of [...feedbackStrings, null]) {
      if (text === null && ["quote", "quoteText"].includes(field)) continue;
      const row = h.state[family.model].find(
        (r) => inEvent(r) && eligible(family.model, r),
      )!;
      row[field] = text;
      if (family.model === "sessionPullQuote") row.sourceExcerpt = text;
      row[name] = text ?? "Synthetic";
      const metadataFields =
        family.model === "eventTestimonial"
          ? ["authorRole", "authorTitle", "source"]
          : family.model === "sessionPullQuote"
            ? ["source"]
            : [];
      for (const key of metadataFields) row[key] = text;
      for (const suffix of ["", "_for_moderation"]) {
        const actual = decoded(await call(family.list + suffix)).items.find(
          (r) => r.id === row.id,
        )!;
        const expected =
          text === null
            ? null
            : {
                untrustedContent: {
                  value: text
                    .replaceAll("\u0000", "")
                    .trim()
                    .slice(0, 2000),
                  truncated: text.length > 2000,
                },
              };
        expect(actual[field]).toEqual(expected);
        if (family.model === "sessionPullQuote" && suffix)
          expect(actual.sourceExcerpt).toEqual(expected);
        expect(row[field]).toBe(text);
        for (const key of metadataFields)
          if (key in actual)
            expect(actual[key]).toBe(
              text === null
                ? null
                : text
                    .replaceAll("\u0000", "")
                    .trim()
                    .slice(0, 2000),
            );
        expect(actual[name]).toBe(
          (text ?? "Synthetic")
            .replaceAll("\u0000", "")
            .trim()
            .slice(0, 2000),
        );
      }
    }
  });
}
for (const f of families.filter((f) => f.mutation)) {
  const target = () =>
    h.state[f.model].find((r) => inEvent(r) && r.status === "PENDING")!;
  const args = (r = target()) => ({ [f.idKey]: r.id, isHighlighted: true });
  const commit = (r = target()) => ({
    ...args(r),
    dryRun: false,
    expectedStatus: r.status,
    expectedIsHighlighted: r.isHighlighted,
  });
  it(`${f.mutation} validates, scopes and compares expectations before no_change`, async () => {
    for (const value of [null, 42, [], {}])
      expect(
        (await call(f.mutation, { ...args(), [f.idKey]: value })).error
          ?.message,
      ).toMatch(/^validation_error:/);
    for (const id of [
      "",
      " ",
      "x".repeat(65),
      "missing",
      h.state[f.model].find((r) => !inEvent(r))!.id,
    ])
      expect(
        (await call(f.mutation, { ...args(), [f.idKey]: id })).error,
      ).toEqual({ code: -32000, message: "not_found: Feedback not found" });
    for (const patch of [
      { status: "PUBLISHED" },
      { isHighlighted: "true" },
      { expectedStatus: 1 },
      { expectedIsHighlighted: null },
      { dryRun: "false" },
      { confirm: 1 },
      { mode: "organizer" },
    ])
      expect(
        (await call(f.mutation, { ...args(), ...patch })).error?.message,
      ).toMatch(/^validation_error:/);
    expect(
      (await call(f.mutation, { ...args(), dryRun: false })).error?.message,
    ).toMatch(/^validation_error:/);
    expect(
      decoded(
        await call(f.mutation, {
          ...args(),
          isHighlighted: false,
          expectedStatus: "APPROVED",
        }),
      ).code,
    ).toBe("conflict");
    expect(
      decoded(await call(f.mutation, { ...args(), isHighlighted: false })).code,
    ).toBe("no_change");
    expect(h.writes).toBe(0);
    expect(h.state.auditLog).toEqual([]);
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
  it(`${f.mutation} previews, commits once, records minimal diffs and rolls back on audit failure`, async () => {
    const original = structuredClone(target());
    const preview = decoded(await call(f.mutation, args()));
    expect(preview.code).toBe("preview");
    expect(preview.row.isHighlighted).toBe(true);
    expect(target()).toEqual(original);
    const applied = decoded(
      await call(f.mutation, { ...commit(), dryRun: true, confirm: true }),
    );
    expect(applied.code).toBe("applied");
    expect(applied.applied).toBe(true);
    expect(target().isHighlighted).toBe(true);
    expect(h.writes).toBe(1);
    expect(h.state.auditLog).toHaveLength(1);
    expect(h.state.auditLog[0].diff).toEqual({
      before: { isHighlighted: false },
      after: { isHighlighted: true },
      principalType: "API_KEY",
    });
    expect(mocks.revalidate.mock.calls.length).toBe(
      f.model === "sessionReview" ? 0 : f.model === "eventReview" ? 5 : 3,
    );
    mocks.revalidate.mockClear();
    expect(decoded(await call(f.mutation, commit())).code).toBe("no_change");
    expect(h.writes).toBe(1);
    expect(h.state.auditLog).toHaveLength(1);
    expect(mocks.revalidate).not.toHaveBeenCalled();
    const before = structuredClone(h.state);
    h.auditFailure = true;
    const failed = await call(f.mutation, { ...commit(), status: "APPROVED" });
    expect(failed.error?.message).toBe(
      "feedback_error: Feedback operation failed",
    );
    expect(h.state).toEqual(before);
    expect(mocks.revalidate).not.toHaveBeenCalled();
    h.auditFailure = false;
    h.writeFailure = true;
    expect(
      (await call(f.mutation, { ...commit(), status: "APPROVED" })).error
        ?.message,
    ).toBe("feedback_error: Feedback operation failed");
    expect(h.state).toEqual(before);
  });
  it(`${f.mutation} catches a concurrent status change and never returns another event's winner`, async () => {
    h.race = () => {
      target().status = "REJECTED";
    };
    const response = decoded(await call(f.mutation, commit()));
    expect(response.code).toBe("conflict");
    expect(response.row.status).toBe("REJECTED");
    expect(h.writes).toBe(0);
    expect(h.state.auditLog).toEqual([]);
    h.state[f.model].find((r) => r.id === response.row.id)!.status = "PENDING";
    h.race = () => {
      h.state[f.model] = h.state[f.model].filter((r) => r.id !== target().id);
    };
    expect((await call(f.mutation, commit())).error?.message).toBe(
      "not_found: Feedback not found",
    );
    expect(h.state.auditLog).toEqual([]);
  });
}
it("preserves router error precedence and protected discovery for system-wide and scoped keys", async () => {
  for (const f of families) {
    expect((await call(f.list, { eventId: "event-b" })).error?.code).toBe(
      -32602,
    );
    expect(
      (await call(f.list, {}, { ...admin, eventId: null })).error?.message,
    ).toMatch(/^validation_error:/);
    expect(
      (await call(`${f.list}_for_moderation`, {}, { ...admin, eventId: null }))
        .error?.code,
    ).toBe(-32602);
    for (const role of [null, "speaker_admin"] as const)
      for (const scoped of [true, false]) {
        const ctx = { ...admin, role, eventId: scoped ? "event-a" : null };
        expect(
          (await call(`${f.list}_for_moderation`, { eventId: "event-a" }, ctx))
            .error?.code,
        ).toBe(-32003);
        if (f.mutation)
          expect(
            (await call(f.mutation, { eventId: "event-a" }, ctx)).error?.code,
          ).toBe(-32003);
      }
  }
  expect(h.state.auditLog).toEqual([]);
});

it("does not expose read-audit database diagnostics through the dispatcher", async () => {
  h.auditFailure = true;
  const response = await call("list_event_reviews");
  expect(response.error?.message).toBe(
    "feedback_error: Feedback operation failed",
  );
  expect(h.state.auditLog).toEqual([]);
});

import { GET } from "@/app/api/v1/events/[slug]/sessions/[id]/reviews/route";
import RecapPage from "@/app/(public)/events/[eventSlug]/recap/page";
import SpeakerPage from "@/app/(public)/events/[eventSlug]/speakers/[speakerId]/page";
vi.mock("@/app/(public)/events/[eventSlug]/recap/RecapClient", () => ({
  RecapClient: "recap-test-client",
}));
async function publicSessionReviews() {
  const response = await GET(
    new NextRequest(
      "http://localhost/api/v1/events/event-a/sessions/session-event-a/reviews",
    ),
    { params: Promise.resolve({ slug: "event-a", id: "session-event-a" }) },
  );
  expect(response.status).toBe(200);
  return (await response.json()).reviews;
}
it("matches actual public review/testimonial loaders and GET before and after highlight", async () => {
  for (const [model, tool, idKey] of [
    ["sessionReview", "moderate_session_review", "reviewId"],
    ["eventReview", "moderate_event_review", "reviewId"],
    ["eventTestimonial", "moderate_testimonial", "testimonialId"],
  ] as const) {
    const row = h.state[model].find(
      (r) =>
        inEvent(r) &&
        (model === "eventTestimonial"
          ? r.status === "APPROVED" && r.consentedAt === null
          : r.status === "PENDING"),
    )!;
    decoded(
      await call(tool, {
        [idKey]: row.id,
        isHighlighted: true,
        confirm: true,
        expectedStatus: row.status,
        expectedIsHighlighted: false,
      }),
    );
  }
  const views = [
    await publicSessionReviews(),
    (await loadPublicEventReviewSocialProof("event-a", { featuredLimit: 100 }))
      .featured,
    await loadEventApprovedTestimonials("event-a", { limit: 100 }),
  ];
  for (const [index, family] of families.slice(0, 3).entries()) {
    const actual = decoded(await call(family.list));
    expect(actual.items.map((r) => r.id).sort()).toEqual(
      views[index].map((r: { id: string }) => r.id).sort(),
    );
    for (const row of views[index]) {
      const mcp = actual.items.find((r) => r.id === row.id)!;
      const narrativeField =
        family.model === "eventTestimonial" ? "quote" : "comment";
      expect(mcp[narrativeField]).toEqual({
        untrustedContent: { value: row[narrativeField], truncated: false },
      });
      expect(Object.keys(mcp).sort()).toEqual(
        Object.keys(JSON.parse(JSON.stringify(row))).sort(),
      );
    }
  }
});
it("preserves every organizer guard, mutation effect, revalidation set and public visibility", async () => {
  const cases = [
    {
      model: "eventReview",
      call: (id: string) =>
        eventActions.setEventReviewStatus(id, "APPROVED", "event-a"),
      patch: { status: "APPROVED" },
    },
    {
      model: "eventReview",
      call: (id: string) =>
        eventActions.toggleEventReviewHighlight(id, "event-a"),
      patch: { isHighlighted: true },
    },
    {
      model: "eventReview",
      call: (id: string) =>
        globalActions.setConferenceReviewStatus(id, "APPROVED"),
      patch: { status: "APPROVED" },
    },
    {
      model: "eventReview",
      call: (id: string) => globalActions.toggleConferenceReviewHighlight(id),
      patch: { isHighlighted: true },
    },
    {
      model: "eventTestimonial",
      call: (id: string) => globalActions.setTestimonialStatus(id, "APPROVED"),
      patch: { status: "APPROVED" },
    },
    {
      model: "eventTestimonial",
      call: (id: string) => globalActions.toggleTestimonialHighlight(id),
      patch: { isHighlighted: true },
    },
    {
      model: "sessionReview",
      call: async (id: string) => {
        const response = await PATCH(
          new NextRequest("http://localhost/api/admin/reviews/" + id, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ status: "APPROVED" }),
          }),
          { params: Promise.resolve({ id }) },
        );
        expect(response.status).toBe(200);
      },
      patch: { status: "APPROVED" },
    },
  ];
  for (const test of cases) {
    h.state = feedbackFixtureState() as unknown as Record<string, FixtureRow[]>;
    const row = h.state[test.model].find(
      (r) => inEvent(r) && r.status === "PENDING",
    )!;
    const before = structuredClone(h.state),
      family = families.find((f) => f.model === test.model)!;
    decoded(
      await call(family.mutation, {
        [family.idKey]: row.id,
        ...test.patch,
        confirm: true,
        expectedStatus: row.status,
        expectedIsHighlighted: row.isHighlighted,
      }),
    );
    if ("status" in test.patch) expect(h.state.auditLog[0].diff).toEqual({
      before: { status: "PENDING" }, after: { status: "APPROVED" }, principalType: "API_KEY",
    });
    const expected = structuredClone(h.state[test.model]),
      paths = mocks.revalidate.mock.calls.map((c) => c[0]).sort();
    const publicView = decoded(await call(family.list));
    h.state = before;
    mocks.revalidate.mockClear();
    await test.call(row.id as string);
    expect(h.state[test.model]).toEqual(expected);
    expect(mocks.revalidate.mock.calls.map((c) => c[0]).sort()).toEqual(paths);
    expect(decoded(await call(family.list))).toEqual(publicView);
    expect(mocks.guard).toHaveBeenCalled();
    mocks.revalidate.mockClear();
    mocks.guard.mockRejectedValueOnce(new Error("synthetic-denial"));
    const snapshot = structuredClone(h.state);
    if (test.model === "sessionReview") {
      mocks.guard.mockReset();
      mocks.guard.mockResolvedValueOnce(new Response(null, { status: 403 }));
      const denial = await PATCH(
        new NextRequest("http://localhost/api/admin/reviews/x", {
          method: "PATCH",
          body: "{}",
        }),
        { params: Promise.resolve({ id: row.id as string }) },
      );
      expect(denial.status).toBe(403);
    } else
      await expect(test.call(row.id as string)).rejects.toThrow(
        "synthetic-denial",
      );
    expect(h.state).toEqual(snapshot);
    expect(mocks.revalidate).not.toHaveBeenCalled();
    mocks.guard.mockReset();
    mocks.guard.mockResolvedValue(undefined);
  }
});
it("executes recap and speaker-page queries and excludes unpublished quote contexts", async () => {
  const recap = await RecapPage({
    params: Promise.resolve({ eventSlug: "event-a" }),
    searchParams: Promise.resolve({}),
  });
  expect(JSON.stringify(recap)).toContain("PUBLISHED narrative");
  for (const status of ["CANDIDATE", "SELECTED", "REJECTED"])
    expect(JSON.stringify(recap)).not.toContain(`${status} narrative`);
  const speaker = await SpeakerPage({
    params: Promise.resolve({
      eventSlug: "event-a",
      speakerId: "session-event-a",
    }),
  });
  expect(
    JSON.stringify(speaker, (key, value) =>
      key === "type" ? undefined : value,
    ),
  ).toContain("pq-event-a-PUBLISHED");
  expect(
    JSON.stringify(speaker, (key, value) =>
      key === "type" ? undefined : value,
    ),
  ).not.toContain("private-excerpt");
  h.state.event[0].scheduleStatus = "DRAFT";
  expect(decoded(await call("list_pull_quotes")).items).toEqual([]);
  h.state.event[0].scheduleStatus = "PUBLISHED";
  h.state.session[0].isPublished = false;
  expect(decoded(await call("list_pull_quotes")).items).toEqual([]);
  h.state.session[0].isPublished = true;
  h.state.event[0].status = "PUBLISHED";
  expect(decoded(await call("list_pull_quotes")).items).toHaveLength(1);
  h.state.session[0].startTime = new Date("2020-01-01");
  expect(decoded(await call("list_pull_quotes")).items).toEqual([]);
  h.state.session[0].startTime = h.state.event[0].startDate;
  h.state.session[0].speakerName = null;
  expect(decoded(await call("list_pull_quotes")).items).toEqual([]);
  // Session reviews intentionally do not acquire the quote publication gates.
  h.state.session[0].isPublished = false;
  expect(decoded(await call("list_session_reviews")).items).toHaveLength(1);
});
it("serializes every mutation outcome as untrusted data and keeps source text unchanged", async () => {
  for (const f of families.filter((f) => f.mutation))
    for (const raw of feedbackStrings) {
      const row = h.state[f.model].find((r) => inEvent(r))!,
        field = f.model === "eventTestimonial" ? "quote" : "comment";
      row[field] = raw;
      row.status = "PENDING";
      row.isHighlighted = false;
      const args = { [f.idKey]: row.id, isHighlighted: true };
      const results = [
        decoded(await call(f.mutation, args)),
        decoded(
          await call(f.mutation, { ...args, expectedStatus: "REJECTED" }),
        ),
        decoded(
          await call(f.mutation, {
            ...args,
            confirm: true,
            expectedStatus: "PENDING",
            expectedIsHighlighted: false,
          }),
        ),
        decoded(await call(f.mutation, args)),
      ];
      expect(results.map((r) => r.code)).toEqual([
        "preview",
        "conflict",
        "applied",
        "no_change",
      ]);
      for (const result of results) {
        exactKeys(f.model, result.row, "moderation");
        expect(result.row[field]).toEqual({
          untrustedContent: {
            value: raw
              .replaceAll("\u0000", "")
              .trim()
              .slice(0, 2000),
            truncated: raw.length > 2000,
          },
        });
      }
      expect(row[field]).toBe(raw);
    }
});

it("never calls the mutation, audit builder or cache on no_change and rejects empty patches", async () => {
  const audit = vi.spyOn(auditHelpers, "auditLogCreateData");
  for (const f of families.filter((f) => f.mutation)) {
    const row = h.state[f.model].find((r) => inEvent(r))!;
    const args = {
      [f.idKey]: row.id,
      status: row.status,
      isHighlighted: row.isHighlighted,
      expectedStatus: row.status,
      expectedIsHighlighted: row.isHighlighted,
      confirm: true,
    };
    expect(decoded(await call(f.mutation, args)).code).toBe("no_change");
    expect(
      (await call(f.mutation, { [f.idKey]: row.id })).error?.message,
    ).toMatch(/^validation_error:/);
  }
  expect(h.writes).toBe(0);
  expect(audit).not.toHaveBeenCalled();
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(h.state.auditLog).toEqual([]);
  audit.mockRestore();
});
it("rejects null/array/object identifiers and session filters without reads or audits", async () => {
  for (const value of [null, [], {}, 42, "", " x ", "x".repeat(65)]) {
    expect(
      (await call("list_session_reviews", { sessionId: value })).error?.message,
    ).toMatch(/^validation_error:/);
    // An inherited event reaches handler validation; a mismatched explicit string is rejected earlier.
    expect(
      (await call("list_event_reviews", { eventId: value })).error,
    ).toBeDefined();
  }
  expect(h.state.auditLog).toEqual([]);
});

it("preserves every declared nullable output field as null", async () => {
  for (const f of families)
    for (const view of ["public", "moderation"] as const) {
      const row = h.state[f.model].find(
        (r) => inEvent(r) && eligible(f.model, r),
      )!;
      for (const { key, nullable } of MCP_FEEDBACK_SERIALIZED_KEYS[f.model][
        view
      ]) {
        if (!nullable) continue;
        row[key] = null;
        const result = decoded(
          await call(f.list + (view === "moderation" ? "_for_moderation" : "")),
        );
        expect(result.items.find((r) => r.id === row.id)![key]).toBeNull();
      }
    }
});
it("denies protected calls and discovery before any reader for both lower roles and scopes", async () => {
  const spies = families.map((f) => vi.spyOn(readers, f.reader));
  for (const role of [null, "speaker_admin"] as const)
    for (const scoped of [true, false]) {
      const ctx = { ...admin, role, eventId: scoped ? "event-a" : null };
      const listed = await handleMcpRequest(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        ctx,
      );
      const names = (listed.result as { tools: { name: string }[] }).tools.map(
        (t) => t.name,
      );
      for (const f of families) {
        expect(names).toContain(f.list);
        expect(names).not.toContain(f.list + "_for_moderation");
        expect(
          (await call(f.list + "_for_moderation", { eventId: "event-a" }, ctx))
            .error?.code,
        ).toBe(-32003);
        if (f.mutation) expect(names).not.toContain(f.mutation);
      }
    }
  for (const spy of spies) {
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }
  expect(h.writes).toBe(0);
  expect(h.state.auditLog).toEqual([]);
});
