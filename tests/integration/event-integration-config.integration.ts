/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";

type TransactionWork = (tx: Prisma.TransactionClient) => Promise<unknown>;
type TransactionOptions = Parameters<PrismaClient["$transaction"]>[1];

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/event-permission", () => ({ requireEventPermission: vi.fn().mockResolvedValue("organizer") }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { saveEventIntegrationConfigAction } from "@/app/(admin)/organizer/events/[slug]/integrations/actions";
import { saveBeehiivFieldMappingsAction, saveBeehiivSignupRoutingAction, saveBeehiivCfpSubmissionTagsAction } from "@/app/(admin)/organizer/events/[slug]/esp/actions";

// All non-empty provider selections are covered by unit tests; these races clear routing without I/O.
vi.mock("@/lib/site-integration-settings", () => ({ resolveEspBinding: vi.fn().mockResolvedValue({ espEnabled: false }) }));

const mapping = [{ id: "rule", source: "ticketTypeName", target: "tier", transform: "copy" }];

describeWithPostgres("event integration partial writes (#485)", (getDb) => {
  async function fixture(integrationId: string, config?: Prisma.InputJsonValue) {
    const db = getDb();
    state.client = db.client;
    const event = await db.client.event.create({ data: {
      name: "Integration race", slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    if (config) await db.client.eventIntegration.create({ data: { eventId: event.id, integrationId, enabled: true, config } });
    return { event, key: { eventId: event.id, integrationId } };
  }

  async function race(workers: (() => Promise<{ success: boolean }>)[]) {
    const client = getDb().client;
    const transaction = client.$transaction.bind(client);
    let arrivals = 0;
    let attempts = 0;
    const conflicts: string[] = [];
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const timer = setTimeout(release, 5_000);
    const observed = vi.spyOn(client, "$transaction").mockImplementation((async (work: TransactionWork, options: TransactionOptions): Promise<unknown> => {
      attempts++;
      try {
        return await transaction(async (tx) => {
          const read = tx.eventIntegration.findUnique.bind(tx.eventIntegration);
          const delegate = new Proxy(tx.eventIntegration, { get(target, property) {
            if (property !== "findUnique") return Reflect.get(target, property);
            return async (args: Parameters<typeof read>[0]) => {
              const row = await read(args);
              if (arrivals < 2) {
                arrivals++;
                if (arrivals === 2) release();
                await barrier;
                expect(arrivals).toBe(2);
              }
              return row;
            };
          } });
          return work(new Proxy(tx, { get(target, property) {
            return property === "eventIntegration" ? delegate : Reflect.get(target, property);
          } }));
        }, options);
      } catch (error) {
        expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
        conflicts.push((error as Prisma.PrismaClientKnownRequestError).code);
        throw error;
      }
    }) as typeof client.$transaction);
    try {
      const results = await Promise.all(workers.map((worker) => worker()));
      expect(results.map((result) => result.success)).toEqual([true, true]);
      expect(arrivals).toBe(2);
      expect(attempts).toBe(3);
      expect(conflicts).toEqual(["P2034"]);
    } finally {
      observed.mockRestore();
      clearTimeout(timer);
      release();
    }
  }

  it.each([false, true])("485-AC1 races disjoint scalar writes with an existing row=%s and rereads on retry", async (existing) => {
    const { event, key } = await fixture("monday", existing ? { registrationsBoardId: "kept" } : undefined);
    await race([
      () => saveEventIntegrationConfigAction(event.slug, "monday", { boardId: "first" }),
      () => saveEventIntegrationConfigAction(event.slug, "monday", { sponsorsBoardId: "second" }),
    ]);
    const observer = getDb().newClient();
    try {
      const rows = await observer.eventIntegration.findMany({ where: key });
      expect(rows).toHaveLength(1);
      expect(rows[0].config).toEqual({ ...(existing ? { registrationsBoardId: "kept" } : {}), boardId: "first", sponsorsBoardId: "second" });
      expect(rows[0].enabled).toBe(existing);
    } finally { await observer.$disconnect(); }
  });

  it("485-AC1 races all four writers and preserves nested omitted routing fields", async () => {
    const { event, key } = await fixture("beehiiv", { signupRouting: { newsletterBoxSignupFlowId: "newsletter", registrationSignupFlowId: "registration" } });
    await race([
      () => saveBeehiivFieldMappingsAction(event.slug, mapping),
      () => saveBeehiivCfpSubmissionTagsAction(event.slug, "Speakers"),
    ]);
    await race([
      () => saveEventIntegrationConfigAction(event.slug, "beehiiv", { notes: "team" }),
      () => saveBeehiivSignupRoutingAction(event.slug, { newsletterBoxSignupFlowId: null }),
    ]);
    const observer = getDb().newClient();
    try {
      const rows = await observer.eventIntegration.findMany({ where: key });
      expect(rows).toHaveLength(1);
      expect(rows[0].config).toEqual({ notes: "team", fieldMappings: mapping, cfpSubmissionTags: ["Speakers"], signupRouting: { registrationSignupFlowId: "registration" } });
      expect(rows[0].enabled).toBe(true);
    } finally { await observer.$disconnect(); }
  });

  it("485-AC1 retries two disjoint nested routing clears from the current row", async () => {
    const { event, key } = await fixture("beehiiv", {
      notes: "keep", signupRouting: { newsletterBoxSignupFlowId: "newsletter", registrationSignupFlowId: "registration" },
    });
    await race([
      () => saveBeehiivSignupRoutingAction(event.slug, { newsletterBoxSignupFlowId: null }),
      () => saveBeehiivSignupRoutingAction(event.slug, { registrationSignupFlowId: null }),
    ]);
    const observer = getDb().newClient();
    try {
      const rows = await observer.eventIntegration.findMany({ where: key });
      expect(rows).toHaveLength(1);
      expect(rows[0].config).toEqual({ notes: "keep" });
      expect(rows[0].enabled).toBe(true);
    } finally { await observer.$disconnect(); }
  });

  it("485-AC3 rolls back a write before retry exhaustion without touching another event", async () => {
    const { event, key } = await fixture("beehiiv", { notes: "original" });
    const other = await fixture("beehiiv", { notes: "other event" });
    const client = getDb().client;
    const transaction = client.$transaction.bind(client);
    let attempts = 0;
    const observed = vi.spyOn(client, "$transaction").mockImplementation((async (work: TransactionWork, options: TransactionOptions): Promise<unknown> => transaction(async (tx) => {
      attempts++;
      await work(tx);
      throw new Prisma.PrismaClientKnownRequestError("Test serialization conflict", { code: "P2034", clientVersion: "test" });
    }, options)) as typeof client.$transaction);
    try {
      expect(await saveEventIntegrationConfigAction(event.slug, "beehiiv", { notes: "must roll back" })).toEqual({ success: false, error: "Test serialization conflict" });
      expect(attempts).toBe(3);
    } finally { observed.mockRestore(); }
    const observer = getDb().newClient();
    try {
      expect(await observer.eventIntegration.findUnique({ where: { eventId_integrationId: key } })).toMatchObject({ config: { notes: "original" }, enabled: true });
      expect(await observer.eventIntegration.findUnique({ where: { eventId_integrationId: other.key } })).toMatchObject({ config: { notes: "other event" }, enabled: true });
      expect(await observer.eventIntegration.count({ where: key })).toBe(1);
    } finally { await observer.$disconnect(); }
  });
}, { runChild: createSetsidPostgresRunner() });
