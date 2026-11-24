/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  eventIntegrationUpsert: vi.fn(),
  revalidatePath: vi.fn(),
  listSignupFlows: vi.fn(),
  resolveBeehiivSubscribeTarget: vi.fn(),
  resolveEspBinding: vi.fn(),
}));

// actions.ts dynamically imports this module (`await import(...)`) —
// Vitest's vi.mock intercepts dynamic imports the same as static ones, so
// this mock fully controls target resolution instead of depending on real
// BEEHIIV_API_KEY env state (unset/ambient in the test environment, which
// would make every "connected" test flaky).
vi.mock("@/lib/esp/newsletter-subscribe", () => ({
  resolveBeehiivSubscribeTarget: mocks.resolveBeehiivSubscribeTarget,
}));

// #658 moved ESP config resolution to a deployment-wide singleton; the
// event-scoped ESP actions under test now call resolveEspBinding() before
// falling back to the event's own (legacy, dual-read) columns. Mock it and
// default to passing the eventFallback through unchanged, reproducing this
// suite's pre-#658 behavior (no site-level row configured in tests).
vi.mock("@/lib/site-integration-settings", () => ({
  resolveEspBinding: mocks.resolveEspBinding,
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      findUnique: mocks.eventFindUnique,
    },
    eventIntegration: {
      findUnique: mocks.eventIntegrationFindUnique,
      upsert: mocks.eventIntegrationUpsert,
    },
    $transaction: vi.fn(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          eventIntegration: {
            findUnique: mocks.eventIntegrationFindUnique,
            upsert: mocks.eventIntegrationUpsert,
          },
        }),
    ),
  },
}));

vi.mock("@/lib/esp/sync", () => ({
  bulkSyncEvent: vi.fn(),
}));

vi.mock("@/lib/esp/beehiiv-connection", () => ({
  parseEspConfigFormData: vi.fn(),
  testBeehiivConnection: vi.fn(),
  validateEspConfigInput: vi.fn(),
}));

// The provider constructor itself — actions.ts does `new BeehiivProvider(...)`.
// Must be a real function/class (not an arrow fn) to be usable with `new`.
vi.mock("@/lib/esp/providers/beehiiv", () => ({
  BeehiivProvider: vi.fn().mockImplementation(function BeehiivProviderMock() {
    return { listSignupFlows: mocks.listSignupFlows };
  }),
}));

import {
  getBeehiivSignupRoutingConfigAction,
  saveBeehiivCfpSubmissionTagsAction,
  saveBeehiivSignupRoutingAction,
} from "../../src/app/(admin)/organizer/events/[slug]/esp/actions";

const EVENT_ID = "evt_1";
const SLUG = "test-event";

const CONNECTED_EVENT = {
  id: EVENT_ID,
  slug: SLUG,
  espEnabled: true,
  espProvider: "BEEHIIV",
  espListId: "pub_test",
};

const DISCONNECTED_EVENT = {
  id: EVENT_ID,
  slug: SLUG,
  espEnabled: false,
  espProvider: null,
  espListId: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue("admin_1");
  mocks.eventFindUnique.mockResolvedValue(CONNECTED_EVENT);
  mocks.eventIntegrationFindUnique.mockResolvedValue(null);
  mocks.eventIntegrationUpsert.mockResolvedValue({});
  mocks.listSignupFlows.mockResolvedValue([
    { id: "flow_1", name: "Recs", isDefault: true, entryUrl: "https://example.com/recs" },
  ]);
  mocks.resolveBeehiivSubscribeTarget.mockImplementation(
    (event: { espEnabled?: boolean; espProvider?: string | null; espListId?: string | null } | null) =>
      event?.espEnabled && event.espProvider === "BEEHIIV" && event.espListId
        ? { publicationId: event.espListId, fromEvent: true }
        : null,
  );
  mocks.resolveEspBinding.mockImplementation(
    async (opts?: { eventFallback?: unknown }) =>
      opts?.eventFallback ?? { espEnabled: false, espProvider: null, espListId: null },
  );
});

describe("getBeehiivSignupRoutingConfigAction", () => {
  it("rejects a non-admin", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("not admin"));
    const result = await getBeehiivSignupRoutingConfigAction(SLUG);
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: SLUG,
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it("returns 'Event not found' for an unknown slug", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await getBeehiivSignupRoutingConfigAction(SLUG);
    expect(result).toEqual({ success: false, error: "Event not found" });
  });

  it("returns connected:false with no live flows when the event has no resolvable Beehiiv target", async () => {
    mocks.eventFindUnique.mockResolvedValue(DISCONNECTED_EVENT);
    const result = await getBeehiivSignupRoutingConfigAction(SLUG);
    expect(result).toEqual({
      success: true,
      connected: false,
      signupFlows: [],
      selectedFlowId: null,
      selectedRegistrationFlowId: null,
    });
    expect(mocks.listSignupFlows).not.toHaveBeenCalled();
  });

  it("returns the live signup flows and the stored selection when connected", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        signupRouting: {
          newsletterBoxSignupFlowId: "flow_1",
          registrationSignupFlowId: "flow_reg",
        },
      },
    });

    const result = await getBeehiivSignupRoutingConfigAction(SLUG);

    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: SLUG,
    });
    expect(result.success).toBe(true);
    expect(result.connected).toBe(true);
    expect(result.selectedFlowId).toBe("flow_1");
    expect(result.selectedRegistrationFlowId).toBe("flow_reg");
    expect(result.signupFlows).toEqual([
      { id: "flow_1", name: "Recs", isDefault: true, entryUrl: "https://example.com/recs" },
    ]);
  });

  it("surfaces flowsError without failing the whole action when the live fetch throws", async () => {
    mocks.listSignupFlows.mockRejectedValue(new Error("Beehiiv API error: 500"));

    const result = await getBeehiivSignupRoutingConfigAction(SLUG);

    expect(result.success).toBe(true);
    expect(result.connected).toBe(true);
    expect(result.signupFlows).toEqual([]);
    expect(result.flowsError).toBe("Beehiiv API error: 500");
  });

  it("drops a malformed stored config (foreign keys, wrong type) via the reconstruct parser", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { signupRouting: { newsletterBoxSignupFlowId: 42, apiKey: "leak" } },
    });

    const result = await getBeehiivSignupRoutingConfigAction(SLUG);
    expect(result.selectedFlowId).toBeNull();
  });
});

describe("saveBeehiivSignupRoutingAction", () => {
  it("rejects a non-admin", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("not admin"));
    const result = await saveBeehiivSignupRoutingAction(SLUG, "flow_1");
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: SLUG,
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
  });

  it("rejects a non-string, non-null signupFlowId", async () => {
    const result = await saveBeehiivSignupRoutingAction(
      SLUG,
      42 as unknown as string,
    );
    expect(result).toEqual({
      success: false,
      error: "Invalid signup flow selection",
    });
  });

  it("returns 'Event not found' for an unknown slug", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await saveBeehiivSignupRoutingAction(SLUG, "flow_1");
    expect(result).toEqual({ success: false, error: "Event not found" });
  });

  it("rejects a flow id that isn't in the freshly-fetched live list (stale/removed)", async () => {
    mocks.listSignupFlows.mockResolvedValue([
      { id: "flow_other", name: "Other", isDefault: false, entryUrl: null },
    ]);

    const result = await saveBeehiivSignupRoutingAction(SLUG, "flow_1");

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/no longer exists/i);
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
  });

  it("rejects saving a flow id when the event has no resolvable Beehiiv target", async () => {
    mocks.eventFindUnique.mockResolvedValue(DISCONNECTED_EVENT);

    const result = await saveBeehiivSignupRoutingAction(SLUG, "flow_1");

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not connected/i);
    expect(mocks.listSignupFlows).not.toHaveBeenCalled();
  });

  it("saves a validated flow id, preserving other known config keys on the same row", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { fieldMappings: [{ id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" }] },
    });

    const result = await saveBeehiivSignupRoutingAction(SLUG, "flow_1");

    expect(result).toEqual({
      success: true,
      selectedFlowId: "flow_1",
      selectedRegistrationFlowId: null,
    });
    expect(mocks.eventIntegrationUpsert).toHaveBeenCalledTimes(1);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config).toEqual({
      fieldMappings: [{ id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" }],
      signupRouting: { newsletterBoxSignupFlowId: "flow_1" },
    });
  });

  it("saves both newsletter and registration flow ids", async () => {
    mocks.listSignupFlows.mockResolvedValue([
      { id: "flow_1", name: "Recs", isDefault: true, entryUrl: "https://example.com/recs" },
      { id: "flow_reg", name: "Reg", isDefault: false, entryUrl: null },
    ]);

    const result = await saveBeehiivSignupRoutingAction(SLUG, {
      newsletterBoxSignupFlowId: "flow_1",
      registrationSignupFlowId: "flow_reg",
    });

    expect(result).toEqual({
      success: true,
      selectedFlowId: "flow_1",
      selectedRegistrationFlowId: "flow_reg",
    });
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config.signupRouting).toEqual({
      newsletterBoxSignupFlowId: "flow_1",
      registrationSignupFlowId: "flow_reg",
    });
  });

  it("clearing (null) always succeeds even when disconnected — no Beehiiv call needed to remove a value", async () => {
    mocks.eventFindUnique.mockResolvedValue(DISCONNECTED_EVENT);
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { signupRouting: { newsletterBoxSignupFlowId: "flow_1" } },
    });

    const result = await saveBeehiivSignupRoutingAction(SLUG, null);

    expect(result).toEqual({
      success: true,
      selectedFlowId: null,
      selectedRegistrationFlowId: null,
    });
    expect(mocks.listSignupFlows).not.toHaveBeenCalled();
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config).toEqual({});
  });

  it("preserves a concurrently-written field from a single fresh in-transaction read, not a pre-transaction snapshot (lost-update guard)", async () => {
    // The row already has a registration flow — as if a DIFFERENT, concurrent
    // save committed it after this request loaded the page. This save only
    // supplies the newsletter field. The omitted registration field must be
    // read fresh from INSIDE the same transaction that performs the write —
    // not from any read taken before the transaction opened — or a
    // concurrent partial save can be silently overwritten with a stale
    // value (the class of bug `withSerializableRetry` exists to prevent).
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        signupRouting: { registrationSignupFlowId: "flow_reg_concurrent" },
      },
    });

    const result = await saveBeehiivSignupRoutingAction(SLUG, {
      newsletterBoxSignupFlowId: "flow_1",
    });

    expect(result).toEqual({
      success: true,
      selectedFlowId: "flow_1",
      selectedRegistrationFlowId: "flow_reg_concurrent",
    });
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config.signupRouting).toEqual({
      newsletterBoxSignupFlowId: "flow_1",
      registrationSignupFlowId: "flow_reg_concurrent",
    });
    // Exactly one read of the row: the merge decision and the write must
    // come from the SAME read (inside the transaction), so a retry re-runs
    // both together instead of retrying the write against a stale merge.
    expect(mocks.eventIntegrationFindUnique).toHaveBeenCalledTimes(1);
  });

  it("preserves an existing cfpSubmissionTags list when saving signup routing (#2309)", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        fieldMappings: [
          { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
        ],
        cfpSubmissionTags: ["  2027 Speaker Submissions  ", "Alumni"],
      },
    });

    const result = await saveBeehiivSignupRoutingAction(SLUG, "flow_1");

    expect(result.success).toBe(true);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config).toEqual({
      fieldMappings: [
        { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
      ],
      cfpSubmissionTags: ["2027 Speaker Submissions", "Alumni"],
      signupRouting: { newsletterBoxSignupFlowId: "flow_1" },
    });
  });

  it("drops a malformed cfpSubmissionTags value instead of crashing (#2309)", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        cfpSubmissionTags: { tag: "nope" },
        fieldMappings: [
          { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
        ],
      },
    });

    const result = await saveBeehiivSignupRoutingAction(SLUG, "flow_1");

    expect(result.success).toBe(true);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config.cfpSubmissionTags).toBeUndefined();
    expect(call.update.config.fieldMappings).toEqual([
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    expect(call.update.config.signupRouting).toEqual({
      newsletterBoxSignupFlowId: "flow_1",
    });
  });
});

const FIELD_MAPPING = [
  { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
];

describe("saveBeehiivCfpSubmissionTagsAction", () => {
  it("rejects a non-admin before any event read", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("not admin"));
    const result = await saveBeehiivCfpSubmissionTagsAction(SLUG, "Alumni");
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventIntegrationFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
    expect(mocks.requireEventPermission).toHaveBeenCalledTimes(1);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: SLUG,
    });
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
  });

  it("resolves requireEventPermission in the wrapper and the implementation before the event read", async () => {
    const result = await saveBeehiivCfpSubmissionTagsAction(SLUG, "Alumni");
    expect(result.success).toBe(true);
    expect(mocks.requireEventPermission).toHaveBeenCalledTimes(2);
    expect(mocks.requireEventPermission).toHaveBeenNthCalledWith(1, "event:manage", {
      eventSlug: SLUG,
    });
    expect(mocks.requireEventPermission).toHaveBeenNthCalledWith(2, "event:manage", {
      eventSlug: SLUG,
    });
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(2);
    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.requireAdmin.mock.invocationCallOrder[1]!,
    );
    expect(mocks.requireAdmin.mock.invocationCallOrder[1]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0]!,
    );
  });

  it("keeps requireEventPermission as the first await of the wrapper and the implementation", () => {
    function firstAwait(source: string, name: string): string {
      const start = source.indexOf(`export async function ${name}`);
      const next = source.indexOf("\nexport ", start + 1);
      const body = source.slice(start, next === -1 ? source.length : next);
      const awaitAt = body.search(/\bawait\b/);
      let depth = 0;
      for (let i = awaitAt; i < body.length; i += 1) {
        const ch = body[i];
        if (ch === "(" || ch === "{" || ch === "[") depth += 1;
        else if (ch === ")" || ch === "}" || ch === "]") depth -= 1;
        else if (ch === ";" && depth === 0) return body.slice(awaitAt, i).trim();
      }
      return body.slice(awaitAt).trim();
    }
    const wrapper = readFileSync(
      join(process.cwd(), "src/app/(admin)/organizer/events/[slug]/esp/actions.ts"),
      "utf8",
    );
    const impl = readFileSync(
      join(
        process.cwd(),
        "src/app/(admin)/organizer/events/[slug]/esp/actions/cfp-submission-tags.ts",
      ),
      "utf8",
    );
    expect(firstAwait(wrapper, "saveBeehiivCfpSubmissionTagsAction")).toBe(
      'await requireEventPermission("event:manage", { eventSlug }).catch(() => null)',
    );
    expect(firstAwait(impl, "saveBeehiivCfpSubmissionTagsAction")).toBe(
      'await requireEventPermission("event:manage", { eventSlug }).catch(() => null)',
    );
  });

  it("rejects a non-string payload", async () => {
    const result = await saveBeehiivCfpSubmissionTagsAction(
      SLUG,
      42 as unknown as string,
    );
    expect(result).toEqual({ success: false, error: "Invalid CFP submission tags" });
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
  });

  it("returns Event not found for an unknown slug", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await saveBeehiivCfpSubmissionTagsAction(SLUG, "Alumni");
    expect(result).toEqual({ success: false, error: "Event not found" });
  });

  it("preserves signupRouting and fieldMappings when saving tags (#2309)", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        signupRouting: {
          newsletterBoxSignupFlowId: "flow_1",
          registrationSignupFlowId: "flow_reg",
          apiKey: "must-not-survive",
        },
        fieldMappings: FIELD_MAPPING,
        notes: "organizer note",
      },
    });

    const result = await saveBeehiivCfpSubmissionTagsAction(
      SLUG,
      " Alpha , Alpha, Beta ",
    );

    expect(result).toEqual({ success: true, tags: ["Alpha", "Beta"] });
    expect(mocks.listSignupFlows).not.toHaveBeenCalled();
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config).toEqual({
      notes: "organizer note",
      fieldMappings: FIELD_MAPPING,
      signupRouting: {
        newsletterBoxSignupFlowId: "flow_1",
        registrationSignupFlowId: "flow_reg",
      },
      cfpSubmissionTags: ["Alpha", "Beta"],
    });
    expect(JSON.stringify(call.update.config)).not.toMatch(/must-not-survive|apiKey/);
  });

  it("deletes the tag key when the field is blank and still keeps sibling keys", async () => {
    mocks.eventFindUnique.mockResolvedValue(DISCONNECTED_EVENT);
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        cfpSubmissionTags: ["Old"],
        signupRouting: { newsletterBoxSignupFlowId: "flow_1" },
        fieldMappings: FIELD_MAPPING,
      },
    });

    const result = await saveBeehiivCfpSubmissionTagsAction(SLUG, "  ,  ");

    expect(result).toEqual({ success: true, tags: [] });
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config.cfpSubmissionTags).toBeUndefined();
    expect(call.update.config.signupRouting).toEqual({
      newsletterBoxSignupFlowId: "flow_1",
    });
    expect(call.update.config.fieldMappings).toEqual(FIELD_MAPPING);
  });
});
