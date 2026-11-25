/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationQuestionFindMany: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  eventIntegrationUpsert: vi.fn(),
  revalidatePath: vi.fn(),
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

// withSerializableRetry (src/lib/prisma-retry.ts) calls prisma.$transaction
// and passes a `tx` through to saveBeehiivFieldMappingsAction's callback —
// the mock `tx` reuses the same eventIntegration mocks so existing
// assertions against them still work unchanged.
vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      findUnique: mocks.eventFindUnique,
    },
    registrationQuestion: {
      findMany: mocks.registrationQuestionFindMany,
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

import {
  getBeehiivFieldMappingConfigAction,
  saveBeehiivFieldMappingsAction,
} from "../../src/app/(admin)/organizer/events/[slug]/esp/actions";

const EVENT_ID = "evt_1";
const SLUG = "test-event";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue("admin_1");
  mocks.eventFindUnique.mockResolvedValue({ id: EVENT_ID });
  mocks.registrationQuestionFindMany.mockResolvedValue([
    { id: "q1", label: "Dietary restrictions" },
  ]);
  mocks.eventIntegrationFindUnique.mockResolvedValue(null);
  mocks.eventIntegrationUpsert.mockResolvedValue({});
});

describe("getBeehiivFieldMappingConfigAction", () => {
  it("rejects a non-admin", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("not admin"));
    const result = await getBeehiivFieldMappingConfigAction(SLUG);
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: SLUG,
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventIntegrationFindUnique).not.toHaveBeenCalled();
  });

  it("returns 'Event not found' for an unknown slug", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await getBeehiivFieldMappingConfigAction(SLUG);
    expect(result).toEqual({ success: false, error: "Event not found" });
  });

  it("returns only the static catalog and an empty list when nothing is saved (custom-question mapping gated off — #80 code review round 6)", async () => {
    // CUSTOM_QUESTION_MAPPING_ENABLED is permanently false (#989 — see
    // its doc comment in field-mapping.ts) — the event has
    // an active question (q1, per this file's default mock), but it must
    // NOT appear in the catalog while the flag is off.
    const result = await getBeehiivFieldMappingConfigAction(SLUG);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: SLUG,
    });
    expect(result.success).toBe(true);
    expect(result.mappings).toEqual([]);
    expect(result.sourceFields?.map((f) => f.key)).toEqual([
      "ticketTypeName",
      "checkedIn",
    ]);
  });

  it("defensively drops a stored rule referencing a since-deleted question", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        fieldMappings: [
          { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
          { id: "r2", source: "question:deleted", target: "gone", transform: "copy" },
        ],
      },
    });
    const result = await getBeehiivFieldMappingConfigAction(SLUG);
    expect(result.success).toBe(true);
    expect(result.mappings).toEqual([
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
  });
});

describe("saveBeehiivFieldMappingsAction", () => {
  it("rejects a non-admin", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("not admin"));
    const result = await saveBeehiivFieldMappingsAction(SLUG, []);
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: SLUG,
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
  });

  it("returns 'Event not found' for an unknown slug", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await saveBeehiivFieldMappingsAction(SLUG, []);
    expect(result).toEqual({ success: false, error: "Event not found" });
  });

  it("rejects a mapping referencing an unknown source field, without writing", async () => {
    const result = await saveBeehiivFieldMappingsAction(SLUG, [
      { id: "r1", source: "ssn", target: "x", transform: "copy" },
    ]);
    expect(result.success).toBe(false);
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
  });

  it("rejects a question-sourced mapping while custom-question mapping is gated off (#80 code review round 6)", async () => {
    // The event has an active question (q1) per this file's default
    // mock, but with CUSTOM_QUESTION_MAPPING_ENABLED=false it's never in
    // the allowed source-key set, so a rule referencing it must be
    // rejected exactly like a truly unknown source would be.
    const result = await saveBeehiivFieldMappingsAction(SLUG, [
      { id: "r1", source: "question:q1", target: "diet_flag", transform: "copy" },
    ]);
    expect(result.success).toBe(false);
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
  });

  it("upserts EventIntegration with the validated mappings on a valid save", async () => {
    const rawMappings = [
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ];
    const result = await saveBeehiivFieldMappingsAction(SLUG, rawMappings);

    expect(result.success).toBe(true);
    expect(mocks.eventIntegrationUpsert).toHaveBeenCalledTimes(1);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.where.eventId_integrationId).toEqual({
      eventId: EVENT_ID,
      integrationId: "beehiiv",
    });
    expect(call.create.config.fieldMappings).toEqual(rawMappings);
    expect(call.update.config.fieldMappings).toEqual(rawMappings);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      `/organizer/events/${SLUG}/esp`,
    );
  });

  it("preserves Beehiiv's own generic 'notes' field on save (merge, not clobber) — a KNOWN key, not an arbitrary one", async () => {
    // #80 code review round 5: preservation is now a POSITIVE allowlist
    // (preserveKnownConfigKeys) — only keys this codebase explicitly
    // recognizes for "beehiiv" (its own scalar allowlist, or a registered
    // foreign structural key) survive. "notes" is Beehiiv's generic
    // scalar field, owned by the OTHER action (integrations/actions.ts),
    // so it must survive here; an arbitrary unrecognized key must not
    // (covered by the secret-key test below and by construction — the
    // positive-allowlist model has no "everything else passes" branch).
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { notes: "keep-me" },
    });
    await saveBeehiivFieldMappingsAction(SLUG, [
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config.notes).toBe("keep-me");
  });

  it("drops an arbitrary unrecognized key rather than preserving it (positive allowlist, #80 code review round 5)", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { someUnknownKey: "should-not-survive" },
    });
    await saveBeehiivFieldMappingsAction(SLUG, [
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config).not.toHaveProperty("someUnknownKey");
  });

  it("never preserves a secret nested inside an unrecognized wrapper key (#80 code review round 5)", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { settings: { databaseUrl: "postgres://should-never-survive" } },
    });
    await saveBeehiivFieldMappingsAction(SLUG, [
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.update.config).not.toHaveProperty("settings");
    expect(JSON.stringify(call.update.config)).not.toContain("postgres://");
  });

  it("never preserves or returns a secret-looking foreign key when merging (#80 code review rounds 3-4)", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        apiKey: "sk_live_should_never_persist_here",
        token: "sk_live_bare_token_variant",
        apiToken: "sk_live_api_token_variant",
        sessionToken: "sk_live_session_token_variant",
        notes: "keep-me",
      },
    });
    const result = await saveBeehiivFieldMappingsAction(SLUG, [
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    for (const secretKey of ["apiKey", "token", "apiToken", "sessionToken"]) {
      expect(call.update.config).not.toHaveProperty(secretKey);
    }
    expect(JSON.stringify(call.update.config)).not.toContain("sk_live_");
    // The action's own return value never derives from the merged config
    // at all (it only ever returns the freshly-validated mapping rules) —
    // asserted directly rather than assumed, per round-4 review feedback.
    expect(JSON.stringify(result)).not.toContain("sk_live_");
    // A genuinely-foreign, non-secret key is still preserved.
    expect(call.update.config.notes).toBe("keep-me");
  });

  it("scopes the EventIntegration row to the resolved event, never a caller-supplied id", async () => {
    await saveBeehiivFieldMappingsAction(SLUG, [
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0];
    expect(call.create.eventId).toBe(EVENT_ID);
    expect(call.where.eventId_integrationId.eventId).toBe(EVENT_ID);
  });
});
