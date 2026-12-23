/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma, type PrismaClient, type CrmContactCollision } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import * as actions from "@/app/(admin)/organizer/events/[slug]/crm/actions";
import { enrichCrmContactSafe } from "@/lib/crm/enrichment";
import * as snapshotModule from "@/lib/crm/collision-snapshot";
import { revalidatePath } from "next/cache";

const state = vi.hoisted(() => ({ client: undefined as unknown, admin: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/auth", () => ({ requireAdmin: state.admin }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: state.log, warn: state.log, info: state.log }) }));
vi.mock("@/lib/crm/enrichment", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/crm/enrichment")>(),
  enrichCrmContactSafe: vi.fn(),
}));

// Interleave at the production decision read, leaving every result/effect assertion intact.
function observeDecisionRead(db: PrismaClient, inspect: (row: CrmContactCollision | null) => Promise<CrmContactCollision | null>) {
  return db.$extends({ query: { async $queryRaw({ args, query }) {
    const selected = await query(args) as { row: CrmContactCollision | null }[];
    return Promise.all(selected.map(async entry => ({ row: await inspect(entry.row) })));
  } } });
}

const decisions = [
  { name: "accept", action: actions.acceptCrmContactCollisionAction, status: "accepted" },
  { name: "reject", action: actions.rejectCrmContactCollisionAction, status: "rejected" },
  { name: "skip", action: actions.skipCrmContactCollisionAction, status: "skipped" },
] as const;
const legacyRefresh = { success: false, error: "This review token is old — reload the collision queue and try again." };
const unusable = "Stored collision details are unusable. Reload the queue; if this persists, contact an organizer.";
const stale = { success: false, error: "This collision's details changed since you loaded it — refresh and try again." };
// Independent oracle: do not derive these fields or mutations from the production contract.
const changes = [
  { incomingEmail: "changed@example.test" }, { incomingFirstName: "Changed" },
  { incomingLastName: "Changed" }, { incomingCompanyName: "" },
  { incomingJobTitle: "" }, { incomingPhone: "" }, { incomingEventId: "changed-event" },
  { incomingTags: ["second", "first"] }, { incomingRoleHints: ["speaker", "sponsor"] },
  { existingFirstName: "Changed" }, { existingLastName: "Changed" },
  { source: "historical_audit" }, { sourceLabel: "" },
  { incomingEventId: null }, { incomingEventId: "" },
  { incomingFirstName: null }, { incomingFirstName: "" },
  { incomingLastName: null }, { incomingLastName: "" },
  { existingFirstName: null }, { existingFirstName: "" },
  { existingLastName: null }, { existingLastName: "" },
  { incomingTags: ["first", "second", "second"] },
  { incomingRoleHints: ["sponsor", "speaker", "speaker"] },
];

describeWithPostgres("CRM collision snapshot production actions (#471)", getDb => {
  async function fixture() {
    const db = getDb().client;
    state.client = db;
    state.admin.mockReset().mockResolvedValue("test-organizer");
    state.log.mockClear();
    const org = await db.organization.findFirst() ?? await db.organization.create({ data: { name: "Collision proof" } });
    const event = await db.event.create({ data: { name: "Collision proof", slug: randomUUID(), startDate: new Date(), endDate: new Date() } });
    const contact = await db.crmContact.create({ data: {
      organizationId: org.id, email: `${randomUUID()}@example.test`, firstName: "Existing", lastName: "Person",
    } });
    const imported = await actions.applyProspectCsvAction(event.slug,
      `email,first name,last name\n${contact.email},Incoming,Person\n`);
    expect(imported).toMatchObject({ success: true, collisions: 1 });
    const collision = await db.crmContactCollision.findFirstOrThrow({ where: { contactId: contact.id } });
    await db.crmContactCollision.update({ where: { id: collision.id }, data: {
      incomingTags: ["first", "second"], incomingRoleHints: ["sponsor", "speaker"], sourceLabel: null,
    } });
    return { db, event, contact, collision };
  }
  async function snapshot() {
    const db = getDb().client;
    return {
      collisions: await db.crmContactCollision.findMany({ orderBy: { id: "asc" } }),
      contacts: await db.crmContact.findMany({ orderBy: { id: "asc" } }),
      links: await db.crmContactLink.findMany({ orderBy: { id: "asc" } }),
    };
  }
  async function listed(slug: string, id: string) {
    const result = await actions.listCrmContactCollisionsAction(slug);
    expect(result.success).toBe(true);
    if (!result.success) throw new Error("Listing failed");
    const row = result.rows.find(row => row.id === id);
    expect(row).toBeDefined();
    return row!;
  }

  for (const scope of ["other-event", "eventless", "dangling-event"] as const) {
    it(`listing exposes only reviewed client fields with an opaque fingerprint for ${scope}`, async () => {
      const { db, event, collision } = await fixture();
      const other = await db.event.create({ data: { name: "Private event", slug: randomUUID(), startDate: new Date(), endDate: new Date() } });
      const incomingEventId = scope === "eventless" ? null : scope === "other-event" ? other.id : `dangling-${randomUUID()}`;
      await db.crmContactCollision.update({ where: { id: collision.id }, data: { incomingEventId, incomingPhone: "+12025550123" } });
      // Simulate a future selected private field without deriving any expectations from the schema.
      const privateValue = `private-${randomUUID()}`;
      state.client = db.$extends({ query: { crmContactCollision: {
        async findMany({ args, query }) {
          return (await query(args)).map(row => ({ ...row, futurePrivateField: privateValue }));
        },
      } } });
      const before = await snapshot();
      const row = await listed(event.slug, collision.id);
      const serialized = JSON.stringify(row);
      expect(Object.hasOwn(row, "incomingEventId")).toBe(false);
      expect(serialized.includes("incomingEventId")).toBe(false);
      expect(serialized.includes(privateValue)).toBe(false);
      expect(Object.keys(row).sort()).toEqual([
        "id", "status", "source", "sourceLabel", "incomingEmail", "incomingFirstName",
        "incomingLastName", "incomingCompanyName", "incomingJobTitle", "incomingPhone",
        "incomingTags", "incomingRoleHints", "existingFirstName", "existingLastName",
        "createdAt", "snapshotFingerprint",
      ].sort());
      expect(/^v2:[a-f0-9]{64}$/.test(row.snapshotFingerprint)).toBe(true);
      expect(row.snapshotFingerprint.includes(row.incomingEmail)).toBe(false);
      expect(row.snapshotFingerprint.includes(row.incomingPhone!)).toBe(false);
      if (incomingEventId !== null) {
        expect(serialized.includes(incomingEventId)).toBe(false);
        expect(row.snapshotFingerprint.includes(incomingEventId)).toBe(false);
      }
      expect((await listed(event.slug, collision.id)).snapshotFingerprint === row.snapshotFingerprint).toBe(true);
      expect(await snapshot()).toEqual(before);
      expect(state.log).not.toHaveBeenCalled();
    });
  }

  async function legacyToken(decision: typeof decisions[number]) {
    const { db, event, collision } = await fixture();
    const row = await listed(event.slug, collision.id);
    const stored = await db.crmContactCollision.findUniqueOrThrow({ where: { id: row.id } });
    // Independent deployed sorted/joined legacy preimage, with its lossy null/list encoding.
    const legacy = createHash("sha256").update([
      stored.incomingEmail, stored.incomingFirstName ?? "", stored.incomingLastName ?? "",
      stored.incomingCompanyName ?? "", stored.incomingJobTitle ?? "", stored.incomingPhone ?? "",
      stored.incomingEventId ?? "", [...stored.incomingTags].sort().join(","),
      [...stored.incomingRoleHints].sort().join(","), stored.existingFirstName ?? "",
      stored.existingLastName ?? "", stored.source, stored.sourceLabel ?? "",
    ].join("\u241f")).digest("hex");
    const before = await snapshot();
    vi.mocked(enrichCrmContactSafe).mockClear();
    vi.mocked(revalidatePath).mockClear();
    // Also reject the unprefixed exact-JSON token deployed by #766.
    for (const token of [legacy, row.snapshotFingerprint.replace(/^v2:/, "")]) {
      expect(await decision.action(event.slug, row.id, token)).toEqual(legacyRefresh);
      expect(await snapshot()).toEqual(before);
    }
    expect(state.log).not.toHaveBeenCalled();
    expect(enrichCrmContactSafe).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  }
  it("accept refuses every unversioned token even for an unchanged row", () => legacyToken(decisions[0]));
  it("reject refuses every unversioned token even for an unchanged row", () => legacyToken(decisions[1]));
  it("skip refuses every unversioned token even for an unchanged row", () => legacyToken(decisions[2]));

  async function organizationBoundary(decision: typeof decisions[number]) {
    const { db, event, collision } = await fixture();
    const row = await listed(event.slug, collision.id);
    const other = await db.organization.create({ data: { name: "Other collision organization" } });
    await db.crmContactCollision.update({ where: { id: row.id }, data: { organizationId: other.id } });
    const before = await snapshot();
    vi.mocked(enrichCrmContactSafe).mockClear();
    vi.mocked(revalidatePath).mockClear();
    const queue = await actions.listCrmContactCollisionsAction(event.slug);
    expect(queue.success && queue.rows.some(candidate => candidate.id === row.id)).toBe(false);
    for (const id of [row.id, randomUUID()]) {
      expect(await decision.action(event.slug, id, row.snapshotFingerprint)).toEqual({ success: false, error: "Collision not found" });
      expect(await snapshot()).toEqual(before);
    }
    expect(state.log).not.toHaveBeenCalled();
    expect(enrichCrmContactSafe).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  }
  it("accept binds the authorized site organization without exposing other collisions", () => organizationBoundary(decisions[0]));
  it("reject binds the authorized site organization without exposing other collisions", () => organizationBoundary(decisions[1]));
  it("skip binds the authorized site organization without exposing other collisions", () => organizationBoundary(decisions[2]));

  async function missingOrganization(decision: typeof decisions[number]) {
    const { db, event, collision } = await fixture();
    const row = await listed(event.slug, collision.id);
    const before = await snapshot();
    let collisionReads = 0;
    const writes: string[] = [];
    vi.mocked(enrichCrmContactSafe).mockClear();
    vi.mocked(revalidatePath).mockClear();
    state.client = db.$extends({ query: {
      organization: { async findFirst() { return null; } },
      async $queryRaw({ args, query }) { collisionReads++; return query(args); },
      $allModels: { async $allOperations({ model, operation, args, query }) {
        if (model === "CrmContactCollision" && /^(find|count|aggregate|groupBy)/.test(operation)) collisionReads++;
        if (/^(create|update|delete|upsert)/.test(operation)) writes.push(`${model}.${operation}`);
        return query(args);
      } },
    } });
    expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({ success: false, error: "Collision not found" });
    expect(collisionReads).toBe(0);
    expect(writes).toEqual([]);
    expect(await snapshot()).toEqual(before);
    expect(state.log).not.toHaveBeenCalled();
    expect(enrichCrmContactSafe).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  }
  it("accept refuses a missing authorized organization", () => missingOrganization(decisions[0]));
  it("reject refuses a missing authorized organization", () => missingOrganization(decisions[1]));
  it("skip refuses a missing authorized organization", () => missingOrganization(decisions[2]));

  async function organizationRace(decision: typeof decisions[number]) {
    const { db, event, collision } = await fixture();
    const row = await listed(event.slug, collision.id);
    const other = await db.organization.create({ data: { name: "Concurrent collision organization" } });
    let before: Awaited<ReturnType<typeof snapshot>> | undefined;
    state.client = observeDecisionRead(db, async selected => {
        await db.crmContactCollision.update({ where: { id: row.id }, data: { organizationId: other.id } });
        before = await snapshot();
        return selected;
    });
    vi.mocked(enrichCrmContactSafe).mockClear();
    vi.mocked(revalidatePath).mockClear();
    expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({
      success: false, error: "Collision was resolved or changed by someone else just now — refresh and try again.",
    });
    expect(before).toBeDefined();
    expect(await snapshot()).toEqual(before);
    expect(state.log).not.toHaveBeenCalled();
    expect(enrichCrmContactSafe).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  }
  it("accept atomically binds the authorized organization", () => organizationRace(decisions[0]));
  it("reject atomically binds the authorized organization", () => organizationRace(decisions[1]));
  it("skip atomically binds the authorized organization", () => organizationRace(decisions[2]));

  async function singleValidation(decision: typeof decisions[number]) {
    const { db, event, collision } = await fixture();
    const row = await listed(event.slug, collision.id);
    let reads = 0;
    state.client = observeDecisionRead(db, async selected => {
        if (!selected) return null;
        return Object.defineProperty({ ...selected }, "sourceLabel", {
          enumerable: true, get() { reads++; return selected.sourceLabel; },
        });
    });
    const validate = vi.spyOn(snapshotModule, "validateCrmCollisionReviewToken");
    try {
      expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toMatchObject({ success: true });
      expect(validate).toHaveBeenCalledTimes(1);
    } finally { validate.mockRestore(); }
    expect(reads).toBe(1);
    expect(await db.crmContactCollision.findUnique({ where: { id: row.id } }))
      .toMatchObject({ status: decision.status, resolvedByUserId: "test-organizer" });
  }
  it("accept validates the selected snapshot once before its atomic claim", () => singleValidation(decisions[0]));
  it("reject validates the selected snapshot once before its atomic claim", () => singleValidation(decisions[1]));
  it("skip validates the selected snapshot once before its atomic claim", () => singleValidation(decisions[2]));

  async function terminalRace(decision: typeof decisions[number]) {
    const { db, event, collision } = await fixture();
    const row = await listed(event.slug, collision.id);
    vi.mocked(enrichCrmContactSafe).mockClear();
    vi.mocked(revalidatePath).mockClear();
    let before: Awaited<ReturnType<typeof snapshot>> | undefined;
    state.client = observeDecisionRead(db, async selected => {
        await db.crmContactCollision.update({ where: { id: row.id }, data: {
          status: "rejected", resolvedByUserId: "competing-organizer", resolvedAt: new Date(),
        } });
        before = await snapshot();
        return selected;
    });
    expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({
      success: false, error: "Collision was resolved or changed by someone else just now — refresh and try again.",
    });
    expect(before).toBeDefined();
    expect(await snapshot()).toEqual(before);
    expect(state.log).not.toHaveBeenCalled();
    expect(enrichCrmContactSafe).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  }
  it("accept refuses a concurrent terminal claim without side effects", () => terminalRace(decisions[0]));
  it("reject refuses a concurrent terminal claim without side effects", () => terminalRace(decisions[1]));
  it("skip refuses a concurrent terminal claim without side effects", () => terminalRace(decisions[2]));

  async function invalidClientToken(decision: typeof decisions[number]) {
    const { db, event, collision } = await fixture();
    const row = await listed(event.slug, collision.id);
    const before = await snapshot();
    let collisionReads = 0;
    state.client = observeDecisionRead(db, async selected => { collisionReads++; return selected; });
    vi.mocked(enrichCrmContactSafe).mockClear();
    vi.mocked(revalidatePath).mockClear();
    for (const token of [undefined, null, "", " ", 123, {}, [], "v2:malformed", `v02:${row.snapshotFingerprint.slice(3)}`, `v3:${row.snapshotFingerprint.slice(3)}`, row.snapshotFingerprint.slice(3)]) {
      const error = token == null || token === "" || token === " "
        ? "Missing snapshot fingerprint — refresh and try again."
        : token === row.snapshotFingerprint.slice(3)
          ? legacyRefresh.error
          : typeof token === "string" && token.startsWith("v3:")
            ? "This review token version is unsupported — reload the collision queue and try again."
            : "Invalid snapshot fingerprint — refresh and try again.";
      expect(await decision.action(event.slug, row.id, token)).toEqual({ success: false, error });
      expect(await snapshot()).toEqual(before);
    }
    expect(collisionReads).toBe(0);
    expect(state.log).not.toHaveBeenCalled();
    expect(enrichCrmContactSafe).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  }
  it("accept rejects invalid client token payloads before collision reads and effects", () => invalidClientToken(decisions[0]));
  it("reject rejects invalid client token payloads before collision reads and effects", () => invalidClientToken(decisions[1]));
  it("skip rejects invalid client token payloads before collision reads and effects", () => invalidClientToken(decisions[2]));


  for (const decision of decisions) {
    it(`${decision.name} succeeds for an unchanged CSV snapshot returned by the real listing`, async () => {
      const { db, event, contact, collision } = await fixture();
      const row = await listed(event.slug, collision.id);
      expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toMatchObject({ success: true });
      expect(await db.crmContactCollision.findUnique({ where: { id: row.id } })).toMatchObject({ status: decision.status, resolvedByUserId: "test-organizer" });
      const links = await db.crmContactLink.findMany({ where: { contactId: contact.id } });
      if (decision.name === "accept") {
        expect(links).toEqual([expect.objectContaining({ eventId: event.id, subjectId: `${contact.id}:${event.id}`, subjectKind: "PARTNER" })]);
        expect(await db.crmContact.findUnique({ where: { id: contact.id } })).toMatchObject({ firstName: "Existing", tags: ["first", "second"] });
      } else {
        expect(links).toEqual([]);
        expect(await db.crmContact.findUnique({ where: { id: contact.id } })).toEqual(contact);
      }
    });

    for (const change of changes) {
      it(`${decision.name} refuses a listed snapshot after ${Object.keys(change)[0]} changes without writes`, async () => {
        const { db, event, collision } = await fixture();
        const row = await listed(event.slug, collision.id);
        await db.crmContactCollision.update({ where: { id: row.id }, data: change });
        const refreshed = await listed(event.slug, row.id);
        expect(refreshed.snapshotFingerprint === row.snapshotFingerprint).toBe(false);
        const before = await snapshot();
        vi.mocked(enrichCrmContactSafe).mockClear();
        vi.mocked(revalidatePath).mockClear();
        expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual(stale);
        expect(await snapshot()).toEqual(before);
        expect(state.log).not.toHaveBeenCalled();
        expect(enrichCrmContactSafe).not.toHaveBeenCalled();
        expect(revalidatePath).not.toHaveBeenCalled();
      });

      it(`${decision.name} atomically refuses a ${Object.keys(change)[0]} refresh after its decision read`, async () => {
        const { db, event, collision } = await fixture();
        const row = await listed(event.slug, collision.id);
        vi.mocked(enrichCrmContactSafe).mockClear();
        vi.mocked(revalidatePath).mockClear();
        let before: Awaited<ReturnType<typeof snapshot>> | undefined;
        state.client = observeDecisionRead(db, async read => {
            // The decision read precedes its transaction: the competing writer uses a separate client.
            await db.crmContactCollision.update({ where: { id: row.id }, data: change });
            before = await snapshot();
            return read;
        });
        expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({
          success: false, error: "Collision was resolved or changed by someone else just now — refresh and try again.",
        });
        expect(before).toBeDefined();
        expect(await snapshot()).toEqual(before);
        expect(state.log).not.toHaveBeenCalled();
        expect(enrichCrmContactSafe).not.toHaveBeenCalled();
        expect(revalidatePath).not.toHaveBeenCalled();
      });
    }

    for (const scope of ["eventless", "other-event", "dangling-event", "non-csv"] as const) {
      it(`${decision.name} preserves main reachability for ${scope} rows`, async () => {
        const { db, event, collision } = await fixture();
        const other = await db.event.create({ data: { name: "Other event", slug: randomUUID(), startDate: new Date(), endDate: new Date() } });
        await db.crmContactCollision.update({ where: { id: collision.id }, data: {
          incomingEventId: scope === "eventless" || scope === "non-csv" ? null : scope === "other-event" ? other.id : "deleted-event",
          source: scope === "non-csv" ? "historical_audit" : "csv_import",
        } });
        const row = await listed(event.slug, collision.id);
        const before = await snapshot();
        let linkAttempted = false;
        state.client = db.$extends({ query: { crmContactLink: {
          async upsert({ args, query }) { linkAttempted = true; return query(args); },
        } } });
        const result = await decision.action(event.slug, row.id, row.snapshotFingerprint);
        if (scope === "dangling-event" && decision.name === "accept") {
          // Main reaches the link write, whose event FK rolls the transaction back (#693).
          expect(linkAttempted).toBe(true);
          expect(result.success).toBe(false);
          expect(await snapshot()).toEqual(before);
        } else {
          expect(result).toMatchObject({ success: true });
        }
      });
    }

    it(`${decision.name} preserves main missing-event and admin denials`, async () => {
      const { event, collision } = await fixture();
      const row = await listed(event.slug, collision.id);
      const before = await snapshot();
      expect(await decision.action("missing-event", row.id, row.snapshotFingerprint)).toEqual({ success: false, error: "Event not found" });
      for (const id of ["", null, 123]) {
        expect(await decision.action(event.slug, id as never, row.snapshotFingerprint)).toEqual({ success: false, error: "Collision id required" });
      }
      state.admin.mockRejectedValue(new Error("Forbidden"));
      expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({ success: false, error: "Forbidden" });
      expect(await actions.listCrmContactCollisionsAction(event.slug)).toEqual({ success: false, error: "Forbidden" });
      expect(await snapshot()).toEqual(before);
    });

    for (const bad of [undefined, 123, ["invalid"]]) {
      it(`${decision.name} fails closed on malformed selected event ${String(bad)}`, async () => {
        const { db, event, collision } = await fixture();
        const row = await listed(event.slug, collision.id);
        const valid = await fixture();
        const validRow = await listed(event.slug, valid.collision.id);
        const before = await snapshot();
        state.client = observeDecisionRead(db, async selected => selected?.id === row.id ? { ...selected, incomingEventId: bad } as never : selected);
        vi.mocked(enrichCrmContactSafe).mockClear();
        vi.mocked(revalidatePath).mockClear();
        expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({ success: false, error: unusable });
        expect(await snapshot()).toEqual(before);
        expect(state.log.mock.calls).toEqual([["Invalid collision snapshot", {
          collisionId: row.id, code: "CRM_COLLISION_SNAPSHOT_INVALID",
        }]]);
        expect(enrichCrmContactSafe).not.toHaveBeenCalled();
        expect(revalidatePath).not.toHaveBeenCalled();
        expect(await decision.action(event.slug, validRow.id, validRow.snapshotFingerprint)).toMatchObject({ success: true });
      });
    }
  }

  it("listing rejects malformed selected data without exposing identifiers or provider details", async () => {
    const { db, event, collision } = await fixture();
    const valid = await fixture();
    const before = await snapshot();
    state.client = db.$extends({ query: { crmContactCollision: {
      async findMany({ args, query }) { return (await query(args)).map(row => row.id === collision.id ? { ...row, incomingEventId: undefined } : row) as never; },
    } } });
    const result = await actions.listCrmContactCollisionsAction(event.slug);
    expect(result).toMatchObject({ success: true, warning: unusable });
    if (!result.success) throw new Error("Listing failed");
    expect(result.rows.some(row => row.id === collision.id)).toBe(false);
    expect(result.rows.some(row => row.id === valid.collision.id)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(collision.incomingEmail);
    expect(await snapshot()).toEqual(before);
    expect(JSON.stringify(state.log.mock.calls)).not.toContain(event.id);
  });

  it("authorizes listing and every decision before any existence query", async () => {
    const { db, event, collision } = await fixture();
    const row = await listed(event.slug, collision.id);
    const before = await snapshot();
    let queries = 0;
    state.client = db.$extends({ query: {
      async $queryRaw() { queries++; throw new Error("Unexpected raw database access"); },
      $allModels: {
      async $allOperations() { queries++; throw new Error("Unexpected database access"); },
    } } });
    state.admin.mockRejectedValue(new Error("Forbidden"));
    for (const slug of [event.slug, "missing-event"]) {
      expect(await actions.listCrmContactCollisionsAction(slug)).toEqual({ success: false, error: "Forbidden" });
      for (const { action } of decisions) {
        expect(await action(slug, row.id, row.snapshotFingerprint)).toEqual({ success: false, error: "Forbidden" });
      }
    }
    expect(queries).toBe(0);
    expect(await snapshot()).toEqual(before);
  });
  it("keeps unexpected decision failures private for all three actions", async () => {
    const { db, event, collision } = await fixture();
    const row = await listed(event.slug, collision.id);
    const before = await snapshot();
    state.client = observeDecisionRead(db, async () => { throw new Error("sentinel-private-decoder-details"); });
    for (const [index, decision] of decisions.entries()) {
      state.log.mockClear();
      vi.mocked(revalidatePath).mockClear();
      expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({
        success: false, error: ["Accept failed", "Reject failed", "Skip failed"][index],
      });
      expect(JSON.stringify(state.log.mock.calls)).not.toContain("sentinel-private-decoder-details");
      expect(revalidatePath).not.toHaveBeenCalled();
      expect(await snapshot()).toEqual(before);
    }
    state.admin.mockRejectedValue(new Error("sentinel-private-auth-details"));
    for (const decision of decisions) {
      expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({ success: false, error: "Collision decision failed" });
      expect(JSON.stringify(state.log.mock.calls)).not.toContain("sentinel-private-auth-details");
      expect(await snapshot()).toEqual(before);
    }
  });

  it("excludes malformed storage before the active ceiling and counts repair rows separately", async () => {
    const { db, event, collision } = await fixture();
    const prefix = randomUUID();
    // All corrupt rows sort ahead of the valid fixture; no schema changes are needed.
    await db.$executeRaw`
      INSERT INTO "CrmContactCollision" ("id", "organizationId", "contactId", "source", "sourceFingerprint",
        "incomingEmail", "incomingSubjectKind", "incomingSubjectId", "incomingTags", "incomingRoleHints", "status", "createdAt")
      SELECT ${prefix} || n, "organizationId", "contactId", "source", ${prefix} || n,
        "incomingEmail", "incomingSubjectKind", "incomingSubjectId", NULL, ARRAY['sentinel-tag'],
        CASE WHEN n <= 5001 THEN 'open' ELSE 'skipped' END, "createdAt" + interval '1 day'
      FROM "CrmContactCollision", generate_series(1, 5002) n WHERE "id" = ${collision.id}`;
    const queries: Prisma.Sql[] = [];
    const sizes: number[] = [];
    state.client = db.$extends({ query: {
      async $queryRaw({ args, query }) { queries.push(args as Prisma.Sql); return query(args); },
      crmContactCollision: { async findMany({ args, query }) { const rows = await query(args); sizes.push(rows.length); return rows; } },
    } });
    try {
      const result = await actions.listCrmContactCollisionsAction(event.slug);
      expect(result).toMatchObject({ success: true, truncated: false, needsRepair: 5002 });
      if (!result.success) throw new Error("Listing failed");
      expect(result.rows.some(row => row.id === collision.id)).toBe(true);
      expect(result.rows.some(row => row.id.startsWith(prefix))).toBe(false);
      expect(JSON.stringify(result)).not.toContain("sentinel-tag");
      expect(sizes.every(size => size <= 5001)).toBe(true);
      const bounded = queries.find(query => /LIMIT/.test(query.sql));
      expect(bounded?.values).toContain(5001);
      expect(bounded?.sql).toMatch(/WHERE[\s\S]+incomingTags[\s\S]+LIMIT/);
      expect(await db.crmContactCollision.count({ where: { id: { startsWith: prefix }, status: { in: ["open", "skipped"] } } })).toBe(5002);
      await db.crmContactCollision.updateMany({ where: { id: { startsWith: prefix } }, data: { incomingTags: [] } });
      const full = await actions.listCrmContactCollisionsAction(event.slug);
      expect(full).toMatchObject({ success: true, truncated: true, needsRepair: 0 });
      expect(full.success && full.rows.length).toBe(5000);
      expect(sizes.at(-1)).toBe(5001);
    } finally {
      await db.crmContactCollision.deleteMany({ where: { id: { startsWith: prefix } } });
    }
  });

  it("classifies every PostgreSQL array corruption without issuing tokens or allowing decisions", async () => {
    const { db, event, collision } = await fixture();
    await db.crmContactCollision.update({ where: { id: collision.id }, data: { incomingTags: [], incomingRoleHints: [] } });
    const row = await listed(event.slug, collision.id);
    const baseline = await actions.listCrmContactCollisionsAction(event.slug);
    expect(baseline).toMatchObject({ success: true, needsRepair: 0 });
    const other = await db.organization.create({ data: { name: "Repair scope" } });
    const originalOrg = collision.organizationId;
    await db.$executeRaw`UPDATE "CrmContactCollision" SET "incomingTags" = NULL WHERE "id" = ${row.id}`;
    for (const change of [{ status: "accepted" }, { status: "rejected" }, { status: "open", organizationId: other.id }]) {
      await db.crmContactCollision.update({ where: { id: row.id }, data: change });
      expect(await actions.listCrmContactCollisionsAction(event.slug)).toMatchObject({ success: true, needsRepair: 0 });
    }
    await db.crmContactCollision.update({ where: { id: row.id }, data: { status: "open", organizationId: originalOrg, incomingTags: [] } });
    for (const field of ["incomingTags", "incomingRoleHints"]) {
      for (const bad of ["NULL", "ARRAY[NULL]::text[]", "ARRAY[['nested']]::text[]", "'[0:0]={shifted}'::text[]"]) {
        await db.$executeRaw(Prisma.sql`UPDATE "CrmContactCollision" SET ${Prisma.raw('"' + field + '"')} = ${Prisma.raw(bad)} WHERE "id" = ${row.id}`);
        const result = await actions.listCrmContactCollisionsAction(event.slug);
        expect(result).toMatchObject({ success: true, needsRepair: 1 });
        expect(result.success && result.rows.some(candidate => candidate.id === row.id)).toBe(false);
        for (const decision of decisions) {
          state.log.mockClear();
          vi.mocked(revalidatePath).mockClear();
          expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({ success: false, error: unusable });
          expect(await db.$queryRaw`SELECT "status", "resolvedAt" FROM "CrmContactCollision" WHERE "id" = ${row.id}`)
            .toEqual([{ status: "open", resolvedAt: null }]);
          expect(state.log.mock.calls).toEqual([["Invalid collision snapshot", { collisionId: row.id, code: "CRM_COLLISION_SNAPSHOT_INVALID" }]]);
          expect(revalidatePath).not.toHaveBeenCalled();
        }
        await db.$executeRaw(Prisma.sql`UPDATE "CrmContactCollision" SET ${Prisma.raw('"' + field + '"')} = ARRAY[]::text[] WHERE "id" = ${row.id}`);
      }
    }
  });

  for (const decision of decisions) {
    it(`${decision.name} never decodes concurrent malformed arrays between classification and loading`, async () => {
      const { db, event, collision } = await fixture();
      const row = await listed(event.slug, collision.id);
      const before = { contacts: await db.crmContact.findMany(), links: await db.crmContactLink.findMany() };
      const writer = getDb().newClient();
      let reads = 0;
      let rowDecodes = 0;
      state.client = db.$extends({ query: {
        async $queryRaw({ args, query }) {
          const selected = await query(args);
          if (++reads === 1) {
            // Commit on another connection after the classifier's database snapshot, before delivery.
            await writer.$executeRaw`UPDATE "CrmContactCollision" SET "incomingTags" = ARRAY[NULL]::text[] WHERE "id" = ${row.id}`;
          }
          return selected;
        },
        crmContactCollision: { async findUnique({ args, query }) { rowDecodes++; return query(args); } },
      } });
      vi.mocked(enrichCrmContactSafe).mockClear();
      vi.mocked(revalidatePath).mockClear();
      try {
        expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({
          success: false, error: "Collision was resolved or changed by someone else just now — refresh and try again.",
        });
        expect(reads).toBe(1);
        expect(rowDecodes).toBe(0);
        expect(state.log).not.toHaveBeenCalled();
        expect(await decision.action(event.slug, row.id, row.snapshotFingerprint)).toEqual({ success: false, error: unusable });
        expect(state.log.mock.calls).toEqual([["Invalid collision snapshot", { collisionId: row.id, code: "CRM_COLLISION_SNAPSHOT_INVALID" }]]);
        expect(await db.$queryRaw`SELECT "status", "resolvedAt" FROM "CrmContactCollision" WHERE "id" = ${row.id}`)
          .toEqual([{ status: "open", resolvedAt: null }]);
        expect({ contacts: await db.crmContact.findMany(), links: await db.crmContactLink.findMany() }).toEqual(before);
        expect(enrichCrmContactSafe).not.toHaveBeenCalled();
        expect(revalidatePath).not.toHaveBeenCalled();
        state.client = db;
        expect(await actions.listCrmContactCollisionsAction(event.slug)).toMatchObject({ success: true, needsRepair: 1 });
      } finally {
        await writer.$disconnect();
        await db.$executeRaw`UPDATE "CrmContactCollision" SET "incomingTags" = ARRAY['first', 'second'] WHERE "id" = ${row.id}`;
      }
    });
  }
}, { runChild: createSetsidPostgresRunner() });
