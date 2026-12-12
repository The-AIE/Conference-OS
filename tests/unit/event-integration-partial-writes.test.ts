/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

type Config = Record<string, unknown>;
type Row = { eventId: string; integrationId: string; enabled: boolean; config: Config };
type Key = { eventId: string; integrationId: string };
const state = vi.hoisted(() => ({
  rows: new Map<string, Row>(), attempts: 0, inTransaction: false,
  failure: undefined as Error | undefined,
  permission: vi.fn(), revalidate: vi.fn(), provider: vi.fn(), log: vi.fn(),
}));
vi.mock("@/lib/event-permission", () => ({ requireEventPermission: state.permission }));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: state.log, warn: state.log, info: state.log }) }));
vi.mock("@/lib/site-integration-settings", () => ({ resolveEspBinding: vi.fn().mockResolvedValue({ espEnabled: true, espProvider: "BEEHIIV", espListId: "publication" }) }));
vi.mock("@/lib/esp/newsletter-subscribe", () => ({ resolveBeehiivSubscribeTarget: () => ({ publicationId: "publication" }) }));
vi.mock("@/lib/esp/providers/beehiiv", () => ({ BeehiivProvider: class { listSignupFlows = state.provider; } }));
vi.mock("@/lib/db", () => {
  const key = (value: Key) => `${value.eventId}/${value.integrationId}`;
  const delegate = (rows: Map<string, Row>) => ({
    findUnique: async ({ where }: { where: { eventId_integrationId: Key } }) => structuredClone(rows.get(key(where.eventId_integrationId)) ?? null),
    upsert: async ({ where, create, update }: { where: { eventId_integrationId: Key }; create: Row; update: Partial<Row> }) => {
      const id = key(where.eventId_integrationId);
      const row = rows.has(id) ? { ...rows.get(id)!, ...update } : create;
      rows.set(id, structuredClone(row));
      return structuredClone(row);
    },
  });
  return { prisma: {
    event: { findUnique: async ({ where }: { where: { slug: string } }) => where.slug === "missing" ? null : ({ id: where.slug, slug: where.slug }) },
    registrationQuestion: { findMany: async () => [] },
    eventIntegration: { findUnique: () => { throw new Error("Root config read forbidden"); }, upsert: () => { throw new Error("Root config write forbidden"); } },
    $transaction: async (work: (tx: { eventIntegration: ReturnType<typeof delegate> }) => Promise<unknown>, options: { isolationLevel: string }) => {
      expect(options.isolationLevel).toBe("Serializable");
      state.attempts++;
      state.inTransaction = true;
      const pending = structuredClone(state.rows);
      try {
        const result = await work({ eventIntegration: delegate(pending) });
        if (state.failure) throw state.failure;
        state.rows = pending;
        return result;
      } finally { state.inTransaction = false; }
    },
  } };
});
import { saveEventIntegrationConfigAction } from "@/app/(admin)/organizer/events/[slug]/integrations/actions";
import { saveBeehiivFieldMappingsAction, saveBeehiivSignupRoutingAction, saveBeehiivCfpSubmissionTagsAction, type SaveBeehiivSignupRoutingInput } from "@/app/(admin)/organizer/events/[slug]/esp/actions";

const sentinel = "credential-sentinel-485";
const mapping = [{ id: "rule", source: "ticketTypeName", target: "tier", transform: "copy" }];
const canonical: Config = { notes: "original", fieldMappings: mapping, signupRouting: { newsletterBoxSignupFlowId: "newsletter", registrationSignupFlowId: "registration" }, cfpSubmissionTags: ["Original"] };
const dirty: Config = {
  ...canonical, token: sentinel, mystery: { password: sentinel },
  fieldMappings: [{ ...mapping[0], token: sentinel, extra: sentinel, valueMap: { token: sentinel } }],
  signupRouting: { ...canonical.signupRouting as Config, token: sentinel, mystery: sentinel },
};
const without = (key: string): Config => Object.fromEntries(Object.entries(canonical).filter(([name]) => name !== key));
const form = (input: unknown, slug = "event") => saveEventIntegrationConfigAction(slug, "beehiiv", input as Config);
const mappings = (input: unknown, slug = "event") => saveBeehiivFieldMappingsAction(slug, input);
const routing = (input: unknown, slug = "event") => saveBeehiivSignupRoutingAction(slug, input as SaveBeehiivSignupRoutingInput);
const tags = (input: unknown, slug = "event") => saveBeehiivCfpSubmissionTagsAction(slug, input as string);
const writers = [
  { name: "form", save: form, input: { notes: "new" } },
  { name: "mapping", save: mappings, input: mapping },
  { name: "routing", save: routing, input: { newsletterBoxSignupFlowId: "new-flow" } },
  { name: "tags", save: tags, input: "Speakers" },
];

beforeEach(() => {
  vi.clearAllMocks();
  state.rows = new Map([["event/beehiiv", { eventId: "event", integrationId: "beehiiv", enabled: true, config: structuredClone(dirty) }], ["other/beehiiv", { eventId: "other", integrationId: "beehiiv", enabled: false, config: { notes: "other" } }]]);
  state.attempts = 0;
  state.inTransaction = false;
  state.failure = undefined;
  state.permission.mockImplementation(async (_permission: string, { eventSlug }: { eventSlug: string }) => {
    if (eventSlug === "other") throw new Error("Denied");
    return "organizer";
  });
  state.provider.mockImplementation(async () => {
    expect(state.inTransaction).toBe(false);
    return [{ id: "new-flow" }];
  });
});

describe("485-AC2 owned fields and sanitation", () => {
  it.each([
    { name: "form strips unowned and secret fields", save: form, input: { notes: " new ", token: sentinel, mystery: sentinel, cfpSubmissionTags: [sentinel] }, config: { ...canonical, notes: "new" }, result: { success: true, config: { notes: "new" }, rejectedKeys: ["cfpSubmissionTags", "mystery", "token"] } },
    { name: "form omission preserves its value", save: form, input: {}, config: canonical, result: { success: true, config: {}, rejectedKeys: [] } },
    ...["", "  ", null, undefined].map((value) => ({ name: `form explicit clear ${String(value)}`, save: form, input: { notes: value }, config: without("notes"), result: { success: true, config: {}, rejectedKeys: [] } })),
    { name: "form discards an invalid owned object", save: form, input: { notes: { token: sentinel } }, config: without("notes"), result: { success: true, config: {}, rejectedKeys: ["notes"] } },
    { name: "mapping reconstructs known fields", save: mappings, input: [{ ...mapping[0], token: sentinel, unknown: sentinel, valueMap: { token: sentinel } }], config: canonical, result: { success: true, mappings: mapping } },
    { name: "mapping explicit clear retains empty array", save: mappings, input: [], config: { ...canonical, fieldMappings: [] }, result: { success: true, mappings: [] } },
    { name: "routing strips unowned and secret fields", save: routing, input: { newsletterBoxSignupFlowId: " new-flow ", token: sentinel, notes: sentinel }, config: { ...canonical, signupRouting: { newsletterBoxSignupFlowId: "new-flow", registrationSignupFlowId: "registration" } }, result: { success: true, selectedFlowId: "new-flow", selectedRegistrationFlowId: "registration" } },
    { name: "routing omission preserves both selections", save: routing, input: {}, config: canonical, result: { success: true, selectedFlowId: "newsletter", selectedRegistrationFlowId: "registration" } },
    ...[null, "", undefined].map((value) => ({ name: `routing explicit clear ${String(value)}`, save: routing, input: { newsletterBoxSignupFlowId: value }, config: { ...canonical, signupRouting: { registrationSignupFlowId: "registration" } }, result: { success: true, selectedFlowId: null, selectedRegistrationFlowId: "registration" } })),
    { name: "routing clears both selections by removing key", save: routing, input: { newsletterBoxSignupFlowId: null, registrationSignupFlowId: null }, config: without("signupRouting"), result: { success: true, selectedFlowId: null, selectedRegistrationFlowId: null } },
    { name: "tags canonicalize strings", save: tags, input: " Speakers, Speakers, ", config: { ...canonical, cfpSubmissionTags: ["Speakers"] }, result: { success: true, tags: ["Speakers"] } },
    { name: "tags explicit clear removes override", save: tags, input: " , ", config: without("cfpSubmissionTags"), result: { success: true, tags: [] } },
  ])("$name", async ({ save, input, config, result }) => {
    expect(await save(input)).toEqual(result);
    expect(state.rows.get("event/beehiiv")).toEqual({ eventId: "event", integrationId: "beehiiv", enabled: true, config });
    expect(state.rows.get("other/beehiiv")).toEqual({ eventId: "other", integrationId: "beehiiv", enabled: false, config: { notes: "other" } });
    expect(JSON.stringify(state.rows.get("event/beehiiv"))).not.toContain(sentinel);
    expect(state.attempts).toBe(1);
    expect(state.log).not.toHaveBeenCalled();
  });

  it("form rejects an invalid integration without a partial write", async () => {
    const before = structuredClone(state.rows);
    expect(await saveEventIntegrationConfigAction("event", "../invalid", { notes: "new" })).toEqual({ success: false, error: "Invalid integration" });
    expect(state.rows).toEqual(before);
    expect(state.attempts).toBe(0);
    expect(state.revalidate).not.toHaveBeenCalled();
  });

  it.each([
    { name: "mapping omission", save: mappings, input: undefined, error: "Field mappings must be a list" },
    { name: "mapping unowned source", save: mappings, input: [{ ...mapping[0], source: "token" }], error: "Mapping row 1 has an unknown source field" },
    { name: "mapping invalid secret wrapper", save: mappings, input: { token: sentinel, mystery: sentinel }, error: "Field mappings must be a list" },
    { name: "routing invalid selection", save: routing, input: { newsletterBoxSignupFlowId: { token: sentinel } }, error: "Invalid newsletter signup flow selection" },
    { name: "routing absent flow", save: routing, input: { newsletterBoxSignupFlowId: "missing" }, error: "That signup flow no longer exists in Beehiiv. Refresh and pick another." },
    { name: "tags omission", save: tags, input: undefined, error: "Invalid CFP submission tags" },
    { name: "tags invalid secret wrapper", save: tags, input: { tags: ["Speakers"], token: sentinel, mystery: sentinel }, error: "Invalid CFP submission tags" },
  ])("$name refuses without a partial write", async ({ save, input, error }) => {
    const before = structuredClone(state.rows);
    expect(await save(input)).toEqual({ success: false, error });
    expect(state.rows).toEqual(before);
    expect(state.attempts).toBe(0);
    expect(state.revalidate).not.toHaveBeenCalled();
  });
});

describe.each(writers)("485-AC3 $name enablement and error compatibility", ({ save, input }) => {
  it.each([true, false, null])("preserves enabled=%s and defaults a new row to disabled", async (enabled) => {
    if (enabled === null) state.rows.delete("event/beehiiv");
    else state.rows.get("event/beehiiv")!.enabled = enabled;
    expect((await save(input)).success).toBe(true);
    expect(state.rows.get("event/beehiiv")!.enabled).toBe(enabled ?? false);
    expect(state.rows.size).toBe(2);
    expect(state.permission).toHaveBeenCalledWith("event:manage", { eventSlug: "event" });
  });
  it.each(["other", "missing"])("refuses unauthorized or missing event %s without mutation", async (slug) => {
    const before = structuredClone(state.rows);
    expect(await save(input, slug)).toEqual({ success: false, error: slug === "other" ? "Unauthorized" : "Event not found" });
    expect(state.rows).toEqual(before);
    expect(state.attempts).toBe(0);
    expect(state.provider).not.toHaveBeenCalled();
  });
  it.each(["P2034", "P2003"])("rolls back and preserves error shape for %s", async (code) => {
    const before = structuredClone(state.rows);
    state.failure = new Prisma.PrismaClientKnownRequestError("Synthetic transaction failure", { code, clientVersion: "test" });
    expect(await save(input)).toEqual({ success: false, error: "Synthetic transaction failure" });
    expect(state.rows).toEqual(before);
    expect(state.attempts).toBe(code === "P2034" ? 3 : 1);
    expect(state.revalidate).not.toHaveBeenCalled();
    expect(state.provider.mock.calls.length).toBe(save === routing ? 1 : 0);
    expect(JSON.stringify(state.log.mock.calls)).not.toContain(sentinel);
  });
});
