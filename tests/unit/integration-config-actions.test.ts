/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventFindUnique: vi.fn(),
  eventIntegrationUpsert: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));

// withSerializableRetry (src/lib/prisma-retry.ts) calls prisma.$transaction
// and passes a `tx` through to the callback — the mock `tx` reuses the same
// eventIntegration mocks so existing assertions on them still work.
vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      findUnique: mocks.eventFindUnique,
    },
    eventIntegration: {
      upsert: mocks.eventIntegrationUpsert,
      findUnique: mocks.eventIntegrationFindUnique,
    },
    $transaction: vi.fn(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          eventIntegration: {
            upsert: mocks.eventIntegrationUpsert,
            findUnique: mocks.eventIntegrationFindUnique,
          },
        }),
    ),
  },
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  saveEventIntegrationConfigAction,
  setEventIntegrationEnabledAction,
} from "../../src/app/(admin)/organizer/events/[slug]/integrations/actions";
import {
  getAllowlistedConfigKeys,
  getConfigFieldsForIntegration,
  getIntegrationEnvStatusMessage,
  isSecretLookingConfigKey,
  sanitizeIntegrationConfig,
} from "@/lib/integrations/config-fields";

const SECRET_VALUE = "sk_live_super_secret_do_not_store_999";

function assertNoSecretLeak(payload: unknown) {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain(SECRET_VALUE);
  expect(serialized).not.toMatch(/sk_live_/i);
}

describe("integration config field registry", () => {
  it("exposes Resend, Twilio, and Monday board fields and falls back to generic notes", () => {
    const resendKeys = getConfigFieldsForIntegration("resend").map((f) => f.key);
    expect(resendKeys).toEqual([
      "fromEmail",
      "fromName",
      "replyTo",
      "replyToVendor",
      "replyToVolunteer",
      "replyToSpeakerGuest",
    ]);

    const twilioKeys = getConfigFieldsForIntegration("twilio").map((f) => f.key);
    expect(twilioKeys).toEqual(["fromNumberOrService", "defaultSenderName"]);

    const mondayKeys = getConfigFieldsForIntegration("monday").map((f) => f.key);
    expect(mondayKeys).toEqual([
      "boardId",
      "registrationsBoardId",
      "sponsorsBoardId",
    ]);

    const twentyKeys = getConfigFieldsForIntegration("twenty").map((f) => f.key);
    expect(twentyKeys).toEqual([
      "peopleObjectName",
      "companiesObjectName",
      "objectName",
    ]);

    const lumaKeys = getConfigFieldsForIntegration("luma").map((f) => f.key);
    expect(lumaKeys).toEqual(["lumaEventId", "lumaCalendarId"]);

    const generic = getConfigFieldsForIntegration("future-provider");
    expect(generic.map((f) => f.key)).toEqual(["notes"]);
    expect(getAllowlistedConfigKeys("stripe").has("notes")).toBe(true);
  });

  it("never allowlists secret-looking keys on any known form", () => {
    for (const id of [
      "resend",
      "twilio",
      "monday",
      "twenty",
      "luma",
      "beehiiv",
      "slack",
      "unknown-x",
    ]) {
      for (const key of getAllowlistedConfigKeys(id)) {
        expect(isSecretLookingConfigKey(key)).toBe(false);
      }
    }
  });

  it("flags bare/compound token key names as secret-looking (#80 code review round 4)", () => {
    // authToken/accessToken/refreshToken were already caught before this
    // widening; token/apiToken/sessionToken/idToken were not — reproduced
    // by Codex as a real gap once partitionExistingConfig (#80) started
    // relying on this pattern as its ONLY defense for non-allowlisted
    // ("foreign") keys, unlike sanitizeIntegrationConfig which also
    // independently requires allowlist membership.
    for (const key of [
      "token",
      "apiToken",
      "sessionToken",
      "idToken",
      "authToken",
      "accessToken",
      "refreshToken",
      "TOKEN",
    ]) {
      expect(isSecretLookingConfigKey(key)).toBe(true);
    }
  });

  it("renders env status without secret values", () => {
    expect(getIntegrationEnvStatusMessage("resend")).toContain("RESEND_API_KEY");
    expect(getIntegrationEnvStatusMessage("twilio")).toMatch(/Account SID/i);
    expect(getIntegrationEnvStatusMessage("monday")).toContain("MONDAY_API_TOKEN");
    expect(getIntegrationEnvStatusMessage("monday")).toMatch(/Never store/i);
    expect(getIntegrationEnvStatusMessage("twenty")).toContain("TWENTY_API_KEY");
    expect(getIntegrationEnvStatusMessage("twenty")).toMatch(/Never store/i);
    expect(getIntegrationEnvStatusMessage("twenty")).toMatch(/100/);
    expect(getIntegrationEnvStatusMessage("luma")).toContain("LUMA_API_KEY");
    expect(getIntegrationEnvStatusMessage("luma")).toMatch(/Never store/i);
    expect(getIntegrationEnvStatusMessage("luma")).toMatch(/200/);
    expect(
      getIntegrationEnvStatusMessage("beehiiv", ["BEEHIIV_API_KEY"]),
    ).toContain("BEEHIIV_API_KEY");
    expect(getIntegrationEnvStatusMessage("resend")).not.toContain(SECRET_VALUE);
  });
});

describe("sanitizeIntegrationConfig", () => {
  it("keeps only allowlisted non-secret fields and strips secret-looking keys", () => {
    const result = sanitizeIntegrationConfig("resend", {
      fromEmail: "events@example.com",
      fromName: "  Demo  ",
      replyTo: "hello@example.com",
      apiKey: SECRET_VALUE,
      api_key: SECRET_VALUE,
      RESEND_API_KEY: SECRET_VALUE,
      authToken: SECRET_VALUE,
      secret: SECRET_VALUE,
      password: SECRET_VALUE,
      accountSid: SECRET_VALUE,
      webhookUrl: SECRET_VALUE,
      notes: "should not persist on resend form",
      nested: { evil: true },
    });

    expect(result.config).toEqual({
      fromEmail: "events@example.com",
      fromName: "Demo",
      replyTo: "hello@example.com",
    });
    expect(result.rejectedKeys).toEqual(
      expect.arrayContaining([
        "apiKey",
        "api_key",
        "RESEND_API_KEY",
        "authToken",
        "secret",
        "password",
        "accountSid",
        "webhookUrl",
        "notes",
        "nested",
      ]),
    );
    assertNoSecretLeak(result);
  });

  it("uses generic notes allowlist for unknown integrations", () => {
    const result = sanitizeIntegrationConfig("future-crm", {
      notes: "CRM sync label",
      apiKey: SECRET_VALUE,
      token: SECRET_VALUE,
    });
    expect(result.config).toEqual({ notes: "CRM sync label" });
    expect(result.rejectedKeys).toEqual(
      expect.arrayContaining(["apiKey", "token"]),
    );
    assertNoSecretLeak(result);
  });

  it("persists only Monday board ids and rejects tokens", () => {
    const result = sanitizeIntegrationConfig("monday", {
      boardId: " 111 ",
      registrationsBoardId: "222",
      sponsorsBoardId: "333",
      apiKey: SECRET_VALUE,
      token: SECRET_VALUE,
      MONDAY_API_TOKEN: SECRET_VALUE,
      notes: "not on monday form",
    });
    expect(result.config).toEqual({
      boardId: "111",
      registrationsBoardId: "222",
      sponsorsBoardId: "333",
    });
    expect(result.rejectedKeys).toEqual(
      expect.arrayContaining([
        "apiKey",
        "token",
        "MONDAY_API_TOKEN",
        "notes",
      ]),
    );
    assertNoSecretLeak(result);
  });

  it("persists only Luma event/calendar ids and rejects API keys (#781)", () => {
    const result = sanitizeIntegrationConfig("luma", {
      lumaEventId: "  evt-abc  ",
      lumaCalendarId: "cal-1",
      apiKey: SECRET_VALUE,
      LUMA_API_KEY: SECRET_VALUE,
      accessToken: SECRET_VALUE,
      notes: "not on luma form",
    });
    expect(result.config).toEqual({
      lumaEventId: "evt-abc",
      lumaCalendarId: "cal-1",
    });
    expect(result.rejectedKeys).toEqual(
      expect.arrayContaining([
        "apiKey",
        "LUMA_API_KEY",
        "accessToken",
        "notes",
      ]),
    );
    assertNoSecretLeak(result);
  });
});

describe("setEventIntegrationEnabledAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.eventFindUnique.mockResolvedValue({
      id: "event_1",
      slug: "demo-event",
    });
    mocks.eventIntegrationUpsert.mockResolvedValue({
      enabled: true,
      eventId: "event_1",
      integrationId: "resend",
    });
  });

  it("upserts enabled state scoped to the event resolved from slug", async () => {
    const result = await setEventIntegrationEnabledAction(
      "demo-event",
      "resend",
      true,
    );

    expect(result).toEqual({ success: true, enabled: true });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: "demo-event" },
      select: { id: true, slug: true },
    });
    expect(mocks.eventIntegrationUpsert).toHaveBeenCalledWith({
      where: {
        eventId_integrationId: {
          eventId: "event_1",
          integrationId: "resend",
        },
      },
      create: {
        eventId: "event_1",
        integrationId: "resend",
        enabled: true,
      },
      update: {
        enabled: true,
      },
      select: {
        enabled: true,
        eventId: true,
        integrationId: true,
      },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      "/organizer/events/demo-event/integrations",
    );
  });

  it("disables an integration with the same event-scoped upsert key", async () => {
    mocks.eventIntegrationUpsert.mockResolvedValue({
      enabled: false,
      eventId: "event_1",
      integrationId: "twilio",
    });

    const result = await setEventIntegrationEnabledAction(
      "demo-event",
      "twilio",
      false,
    );

    expect(result).toEqual({ success: true, enabled: false });
    expect(mocks.eventIntegrationUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId_integrationId: {
            eventId: "event_1",
            integrationId: "twilio",
          },
        },
        create: expect.objectContaining({
          eventId: "event_1",
          integrationId: "twilio",
          enabled: false,
        }),
        update: { enabled: false },
      }),
    );
  });

  it("returns unauthorized without writing", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("nope"));

    const result = await setEventIntegrationEnabledAction(
      "demo-event",
      "resend",
      true,
    );

    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
  });

  it("rejects invalid integration ids before upsert", async () => {
    const result = await setEventIntegrationEnabledAction(
      "demo-event",
      "../evil",
      true,
    );
    expect(result).toEqual({ success: false, error: "Invalid integration" });
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
  });
});

describe("saveEventIntegrationConfigAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.eventFindUnique.mockResolvedValue({
      id: "event_1",
      slug: "demo-event",
    });
    mocks.eventIntegrationFindUnique.mockResolvedValue(null);
    mocks.eventIntegrationUpsert.mockImplementation(
      async (args: {
        create: { config: Record<string, string> };
        update: { config: Record<string, string> };
      }) => ({
        eventId: "event_1",
        config: args.update.config ?? args.create.config,
      }),
    );
  });

  it("persists only allowlisted non-secret fields and strips secrets", async () => {
    const result = await saveEventIntegrationConfigAction(
      "demo-event",
      "resend",
      {
        fromEmail: "events@example.com",
        fromName: "Demo Org",
        replyTo: "reply@example.com",
        apiKey: SECRET_VALUE,
        RESEND_API_KEY: SECRET_VALUE,
        token: SECRET_VALUE,
      },
    );

    expect(result.success).toBe(true);
    expect(result.config).toEqual({
      fromEmail: "events@example.com",
      fromName: "Demo Org",
      replyTo: "reply@example.com",
    });
    expect(result.rejectedKeys).toEqual(
      expect.arrayContaining(["apiKey", "RESEND_API_KEY", "token"]),
    );
    assertNoSecretLeak(result);

    expect(mocks.eventIntegrationUpsert).toHaveBeenCalledWith({
      where: {
        eventId_integrationId: {
          eventId: "event_1",
          integrationId: "resend",
        },
      },
      create: {
        eventId: "event_1",
        integrationId: "resend",
        enabled: false,
        config: {
          fromEmail: "events@example.com",
          fromName: "Demo Org",
          replyTo: "reply@example.com",
        },
      },
      update: {
        config: {
          fromEmail: "events@example.com",
          fromName: "Demo Org",
          replyTo: "reply@example.com",
        },
      },
      select: {
        eventId: true,
      },
    });

    const call = mocks.eventIntegrationUpsert.mock.calls[0]?.[0] as {
      create: { config: Record<string, unknown> };
      update: { config: Record<string, unknown> };
    };
    expect(JSON.stringify(call.create.config)).not.toContain(SECRET_VALUE);
    expect(JSON.stringify(call.update.config)).not.toContain(SECRET_VALUE);
    expect(call.create.config).not.toHaveProperty("apiKey");
    expect(call.update.config).not.toHaveProperty("token");
  });

  it("uses generic notes for unknown integrations and still rejects secrets", async () => {
    const result = await saveEventIntegrationConfigAction(
      "demo-event",
      "future-esp",
      {
        notes: "Pilot rollout",
        api_key: SECRET_VALUE,
        authToken: SECRET_VALUE,
      },
    );

    expect(result.success).toBe(true);
    expect(result.config).toEqual({ notes: "Pilot rollout" });
    expect(result.rejectedKeys).toEqual(
      expect.arrayContaining(["api_key", "authToken"]),
    );
    assertNoSecretLeak(result);

    const call = mocks.eventIntegrationUpsert.mock.calls[0]?.[0] as {
      create: { config: Record<string, unknown>; eventId: string };
    };
    expect(call.create.eventId).toBe("event_1");
    expect(call.create.config).toEqual({ notes: "Pilot rollout" });
  });

  it("returns unauthorized without writing config", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("nope"));

    const result = await saveEventIntegrationConfigAction(
      "demo-event",
      "twilio",
      { defaultSenderName: "Ops" },
    );

    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.eventIntegrationUpsert).not.toHaveBeenCalled();
  });

  it("preserves foreign structured config keys another feature owns instead of wholesale-replacing the JSON column (#80 code review)", async () => {
    // Beehiiv's field-mapping editor (#80) writes `fieldMappings` onto this
    // SAME EventIntegration row via a different action. Before the fix,
    // `update: { config }` here replaced the whole column and would have
    // silently deleted it the moment this generic form was ever saved for
    // "beehiiv".
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        fieldMappings: [
          { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
        ],
        notes: "stale note",
      },
    });

    await saveEventIntegrationConfigAction("demo-event", "beehiiv", {
      notes: "updated note",
    });

    const call = mocks.eventIntegrationUpsert.mock.calls[0][0] as {
      update: { config: Record<string, unknown> };
    };
    expect(call.update.config.fieldMappings).toEqual([
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    // Its OWN allowlisted field is still fully replaced (not merged/appended).
    expect(call.update.config.notes).toBe("updated note");
  });

  it("preserves the signup-routing foreign key alongside fieldMappings on the same beehiiv row (#79)", async () => {
    // #79's newsletter-box → signup-flow routing writes `signupRouting` onto
    // this SAME EventIntegration row via yet another action
    // (saveBeehiivSignupRoutingAction) — must survive this generic form's
    // save exactly like fieldMappings already does above.
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        fieldMappings: [
          { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
        ],
        signupRouting: { newsletterBoxSignupFlowId: "flow_1" },
        notes: "stale note",
      },
    });

    await saveEventIntegrationConfigAction("demo-event", "beehiiv", {
      notes: "updated note",
    });

    const call = mocks.eventIntegrationUpsert.mock.calls[0][0] as {
      update: { config: Record<string, unknown> };
    };
    expect(call.update.config.signupRouting).toEqual({
      newsletterBoxSignupFlowId: "flow_1",
    });
    expect(call.update.config.fieldMappings).toEqual([
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    expect(call.update.config.notes).toBe("updated note");
  });

  it("still clears an integration's own allowlisted field when omitted from the new save (no regression from the merge fix)", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { notes: "will be cleared" },
    });

    await saveEventIntegrationConfigAction("demo-event", "future-esp", {});

    const call = mocks.eventIntegrationUpsert.mock.calls[0][0] as {
      update: { config: Record<string, unknown> };
    };
    expect(call.update.config).not.toHaveProperty("notes");
  });

  it("never preserves or re-exposes a secret-looking foreign key, however it got into storage (#80 code review)", async () => {
    // A secret-looking key should never legitimately exist in this column
    // (sanitizeIntegrationConfig is the only intended write path and
    // already strips these) — this proves the merge-preserve fix doesn't
    // create a NEW way for one to survive/resurface if it somehow did.
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        apiKey: SECRET_VALUE,
        token: SECRET_VALUE,
        apiToken: SECRET_VALUE,
        sessionToken: SECRET_VALUE,
        fieldMappings: [
          { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
        ],
      },
    });

    const result = await saveEventIntegrationConfigAction(
      "demo-event",
      "beehiiv",
      { notes: "ok" },
    );

    assertNoSecretLeak(result);
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0] as {
      update: { config: Record<string, unknown> };
    };
    assertNoSecretLeak(call.update.config);
    expect(call.update.config).not.toHaveProperty("apiKey");
    expect(call.update.config).not.toHaveProperty("token");
    expect(call.update.config).not.toHaveProperty("apiToken");
    expect(call.update.config).not.toHaveProperty("sessionToken");
    // The genuinely-foreign, non-secret key is still preserved.
    expect(call.update.config.fieldMappings).toEqual([
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
  });

  it("drops an arbitrary unrecognized foreign key rather than preserving it (positive allowlist, #80 code review round 5)", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { someUnknownKey: "should-not-survive" },
    });
    await saveEventIntegrationConfigAction("demo-event", "beehiiv", {
      notes: "ok",
    });
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0] as {
      update: { config: Record<string, unknown> };
    };
    expect(call.update.config).not.toHaveProperty("someUnknownKey");
  });

  it("never preserves a secret nested inside an unrecognized wrapper key (#80 code review round 5)", async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { settings: { databaseUrl: "postgres://should-never-survive" } },
    });
    await saveEventIntegrationConfigAction("demo-event", "beehiiv", {
      notes: "ok",
    });
    const call = mocks.eventIntegrationUpsert.mock.calls[0][0] as {
      update: { config: Record<string, unknown> };
    };
    expect(call.update.config).not.toHaveProperty("settings");
    expect(JSON.stringify(call.update.config)).not.toContain("postgres://");
  });
});
