/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #411 — every sponsorship mutator is event-scoped.
 * A read that does not name event_a returns the foreign row, so a missing
 * where-clause writes. A scoped read returns null and the mutator must throw
 * before any create/update/delete.
 */

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Read = (model: string, op: string, args: unknown) => unknown;
type Write = { model: string; op: string; args: unknown };

const { writes, prismaProxy, setReadHandler, defaultRead, createRegistration } = vi.hoisted(() => {
  const writes: Write[] = [];
  const WRITE_OPS = new Set([
    "create",
    "createMany",
    "update",
    "updateMany",
    "delete",
    "deleteMany",
    "upsert",
  ]);
  let readHandler: Read = () => null;

  function isScopedToCaller(where: unknown): boolean {
  if (!where || typeof where !== "object") return false;
  const w = where as Record<string, unknown>;
  if (w.eventId === "event_a") return true;
  const tier = w.tier as { eventId?: string } | undefined;
  if (tier?.eventId === "event_a") return true;
  const eventSponsor = w.eventSponsor as { eventId?: string } | undefined;
  if (eventSponsor?.eventId === "event_a") return true;
  const addOn = w.addOn as { eventId?: string } | undefined;
  if (addOn?.eventId === "event_a") return true;
  const booth = w.booth as { eventSponsor?: { eventId?: string } } | undefined;
  if (booth?.eventSponsor?.eventId === "event_a") return true;
  if (Array.isArray(w.OR)) {
    for (const clause of w.OR as Array<Record<string, unknown>>) {
      if (!clause) continue;
      if (clause.eventId === "event_a") return true;
      const clauseTier = clause.tier as { eventId?: string } | undefined;
      if (clauseTier?.eventId === "event_a") return true;
    }
  }
  const compound = w.eventId_itemKind_itemId as { eventId?: string } | undefined;
  if (compound?.eventId === "event_a") return true;
  return false;
}

const foreign = {
  id: "foreign",
  eventId: "event_b",
  name: "Gold",
  maxSponsors: null as number | null,
  isActive: true,
  inventory: 5,
  status: "ALLOCATED",
  tierId: "tier_b",
  tier: {
    id: "tier_b",
    eventId: "event_b",
    benefitItems: [] as unknown[],
    boothSizeOptions: [] as string[],
    ticketsIncluded: 1,
  },
  event: { id: "event_b", slug: "summit-b", name: "Other" },
  addOns: [] as unknown[],
  benefitItems: [] as unknown[],
  customBenefits: null,
  boothNumber: "9",
  sizeLabel: "10x10",
  tierIds: [] as string[],
  eventSponsorId: null as string | null,
  heldUntil: null as Date | null,
  companyName: "Northwind",
  ticketsIncluded: 1,
  boothSizeOptions: [] as string[],
};

function defaultRead(model: string, op: string, args: unknown): unknown {
  const where = (args as { where?: unknown } | undefined)?.where;
  const scoped = isScopedToCaller(where);

  if (model === "event" && op === "findUnique") {
    const slug = (where as { slug?: string } | undefined)?.slug;
    if (slug === "summit-a") return { id: "event_a", slug: "summit-a" };
    return null;
  }

  if (model === "sponsorCompTicket" && (op === "findFirst" || op === "findUnique" || op === "findUniqueOrThrow")) {
    if (scoped) return null;
    return {
      ...foreign,
      id: "pass_b",
      eventId: "event_b",
      status: "ALLOCATED",
      ticketTypeId: "tt_b",
      claimTokenExpiresAt: null,
      event: { id: "event_b", slug: "summit-a", name: "Wrong" },
    };
  }

  if (op === "findMany") {
    const or = (where as { OR?: Array<{ tierId?: string }> } | undefined)?.OR;
    // A benefit on the foreign sponsor's own tier is visible. The sponsor
    // event check has to reject before this, or status rows get created.
    if (Array.isArray(or) && or.some((clause) => clause?.tierId === "tier_b")) {
      const ids = (where as { id?: { in?: string[] } }).id?.in ?? ["benefit_b"];
      return ids.map((id) => ({ id, tierId: "tier_b" }));
    }
    if (scoped) return [];
    return [{ ...foreign, benefitItems: [] }];
  }
  if (op === "count") return 0;
  if (op === "aggregate") return { _max: { displayOrder: null } };
  if (scoped) return null;
  if (op === "findFirst" || op === "findUnique" || op === "findUniqueOrThrow") {
    if (model === "sponsorTier") return { ...foreign, id: "tier_b", eventId: "event_b" };
    if (model === "sponsorAddOn") return { ...foreign, id: "addon_b", eventId: "event_b" };
    if (model === "eventSponsor") return { ...foreign, id: "es_b", eventId: "event_b" };
    if (model === "boothSpace") {
      return { ...foreign, id: "booth_b", eventId: "event_b", status: "AVAILABLE" };
    }
    return { ...foreign };
  }
  return null;
}

function modelApi(name: string) {
  return new Proxy(
    {},
    {
      get(_target, op: string) {
        return async (args?: unknown) => {
          if (WRITE_OPS.has(op)) {
            writes.push({ model: name, op, args });
            if (op === "updateMany" || op === "deleteMany" || op === "createMany") {
              return { count: 1 };
            }
            return { id: "written", companyName: "Northwind", eventId: "event_a" };
          }
          return readHandler(name, op, args);
        };
      },
    },
  );
}

  const prismaProxy: unknown = new Proxy(
    {
      $transaction: async (fn: (tx: unknown) => unknown) => fn(prismaProxy),
    },
    {
      get(target, prop: string) {
        if (prop in target) return (target as Record<string, unknown>)[prop];
        return modelApi(prop);
      },
    },
  );

  return {
    writes,
    prismaProxy,
    setReadHandler: (next: Read) => {
      readHandler = next;
    },
    defaultRead,
    createRegistration: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({
  prisma: prismaProxy,
}));

vi.mock("@/lib/logger", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock("@/lib/org-partner-contacts", () => ({
  ensurePrimaryFromEmbedded: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/app/(public)/events/[eventSlug]/register/inventory", () => ({
  createRegistrationInInventoryTransaction: createRegistration,
  runInventoryTransaction: async (fn: (tx: unknown) => unknown) => fn(prismaProxy),
  TicketInventoryError: class TicketInventoryError extends Error {},
}));

import {
  addAsset,
  addOffer,
  addSponsorToEvent,
  allocateCompTickets,
  allocateCompTicketsWithClient,
  claimCompTicket,
  confirmBooth,
  createBenefit,
  createBooths,
  createTier,
  deleteAddOn,
  deleteAsset,
  deleteBenefit,
  deleteBooth,
  deleteOffer,
  deleteTier,
  ensureBenefitStatusRows,
  getEffectiveBenefitsForEventSponsor,
  holdBooth,
  markCompTicketSent,
  purchaseAddOn,
  releaseBooth,
  removeAddOnPurchase,
  removeSponsorFromEvent,
  revokeCompTicket,
  setAddOnPaid,
  setBenefitStatus,
  setCompTicketAllotmentOverride,
  setEventSponsorContractUrl,
  setEventSponsorLogoUrl,
  setInventoryCommitment,
  setSponsorPaid,
  updateAddOn,
  updateBenefit,
  updateBooth,
  updateOffer,
  updateTier,
  upsertVirtualBooth,
} from "@/lib/services/sponsorship";

const signup = {
  companyName: "Northwind",
  website: "https://northwind.co",
  contactName: "Eve North",
  contactEmail: "eve@northwind.co",
  logoUrl: "",
  description: "",
  tierId: "tier_b",
};

const cases: Array<{ name: string; run: () => Promise<unknown> }> = [
  {
    name: "allocateCompTicketsWithClient",
    run: () => allocateCompTicketsWithClient(prismaProxy as Parameters<typeof allocateCompTicketsWithClient>[0], {
      eventId: "event_a", eventSponsorId: "es_b", ticketTypeId: "tt_b", count: 1,
    }),
  },
  { name: "updateTier", run: () => updateTier("event_a", "tier_b", { name: "Hijack" }) },
  { name: "deleteTier", run: () => deleteTier("event_a", "tier_b") },
  {
    name: "createBenefit",
    run: () => createBenefit("event_a", "tier_b", { name: "Logo", description: "On the site" }),
  },
  { name: "updateBenefit", run: () => updateBenefit("event_a", "benefit_b", { name: "Logo" }) },
  { name: "deleteBenefit", run: () => deleteBenefit("event_a", "benefit_b") },
  {
    name: "ensureBenefitStatusRows",
    run: () => ensureBenefitStatusRows("event_a", "es_b", ["benefit_b"]),
  },
  {
    name: "getEffectiveBenefitsForEventSponsor",
    run: () => getEffectiveBenefitsForEventSponsor("event_a", "es_b"),
  },
  {
    name: "setBenefitStatus",
    run: () =>
      setBenefitStatus({
        eventId: "event_a",
        eventSponsorId: "es_b",
        benefitId: "benefit_b",
        completed: true,
      }),
  },
  { name: "updateAddOn", run: () => updateAddOn("event_a", "addon_b", { name: "Party" }) },
  { name: "deleteAddOn", run: () => deleteAddOn("event_a", "addon_b") },
  { name: "purchaseAddOn", run: () => purchaseAddOn("event_a", "es_b", "addon_b") },
  { name: "removeAddOnPurchase", run: () => removeAddOnPurchase("event_a", "es_b", "addon_b") },
  { name: "setAddOnPaid", run: () => setAddOnPaid("event_a", "es_b", "addon_b", true) },
  {
    name: "createBooths",
    run: () => createBooths("event_a", { sizeLabel: "10x10", startNumber: 1, count: 1, tierIds: ["tier_b"] }),
  },
  { name: "updateBooth", run: () => updateBooth("event_a", "booth_b", { notes: "taken" }) },
  { name: "deleteBooth", run: () => deleteBooth("event_a", "booth_b") },
  { name: "holdBooth", run: () => holdBooth("event_a", "es_b", "booth_b") },
  { name: "confirmBooth", run: () => confirmBooth("event_a", "es_b", "booth_b") },
  { name: "releaseBooth", run: () => releaseBooth("event_a", "booth_b") },
  {
    name: "upsertVirtualBooth",
    run: () => upsertVirtualBooth("event_a", "es_b", { headline: "Hi", isPublished: true }),
  },
  {
    name: "addOffer",
    run: () => addOffer("event_a", "es_b", { title: "Paper", url: "https://northwind.co/offer" }),
  },
  { name: "updateOffer", run: () => updateOffer("event_a", "offer_b", { title: "Paper" }) },
  { name: "deleteOffer", run: () => deleteOffer("event_a", "offer_b") },
  {
    name: "addAsset",
    run: () => addAsset("event_a", "es_b", { kind: "LINK", url: "https://northwind.co/asset" }),
  },
  { name: "deleteAsset", run: () => deleteAsset("event_a", "asset_b") },
  { name: "addSponsorToEvent", run: () => addSponsorToEvent("event_a", signup) },
  { name: "setSponsorPaid", run: () => setSponsorPaid("event_a", "es_b", true) },
  {
    name: "setEventSponsorLogoUrl",
    run: () => setEventSponsorLogoUrl("event_a", "es_b", "https://northwind.co/logo.png"),
  },
  {
    name: "setEventSponsorContractUrl",
    run: () => setEventSponsorContractUrl("event_a", "es_b", "https://northwind.co/contract"),
  },
  { name: "removeSponsorFromEvent", run: () => removeSponsorFromEvent("event_a", "es_b") },
  {
    name: "setCompTicketAllotmentOverride",
    run: () => setCompTicketAllotmentOverride("event_a", "es_b", null),
  },
  {
    name: "allocateCompTickets",
    run: () =>
      allocateCompTickets({
        eventId: "event_a",
        eventSponsorId: "es_b",
        ticketTypeId: "tt_a",
        count: 1,
      }),
  },
  { name: "markCompTicketSent", run: () => markCompTicketSent("event_a", "pass_b") },
  { name: "revokeCompTicket", run: () => revokeCompTicket("event_a", "pass_b") },
  {
    name: "setInventoryCommitment",
    run: () => setInventoryCommitment("event_a", "TIER", "tier_b", 3),
  },
];

beforeEach(() => {
  writes.length = 0;
  createRegistration.mockReset();
  setReadHandler(defaultRead);
});

describe("sponsorship mutators reject another event's id (#411)", () => {
  it.each(cases)("$name does not write", async ({ run }) => {
    await expect(run()).rejects.toThrow(/event|no longer open/i);
    expect(writes, "a write ran for an id that is not on event_a").toEqual([]);
    expect(createRegistration).not.toHaveBeenCalled();
  });

  it("addSponsorToEvent attaches a legacy global tier and still counts the cap on this event", async () => {
    setReadHandler((model, op) => {
      if (model === "sponsorTier" && (op === "findUnique" || op === "findUniqueOrThrow")) {
        return { id: "tier_g", eventId: null, name: "Catalog", maxSponsors: 2 };
      }
      if (op === "count") return 0;
      if (op === "findFirst" || op === "findUnique") return null;
      return null;
    });

    await addSponsorToEvent("event_a", { ...signup, tierId: "tier_g" });

    const created = writes.find((write) => write.model === "eventSponsor" && write.op === "create");
    expect(created).toBeTruthy();
    expect((created?.args as { data: { eventId: string; tierId: string } }).data).toMatchObject({
      eventId: "event_a",
      tierId: "tier_g",
    });
  });

  it("addSponsorToEvent refuses a sold-out global tier before creating a sponsor", async () => {
    setReadHandler((model, op) => {
      if (model === "sponsorTier") {
        return { id: "tier_g", eventId: null, name: "Catalog", maxSponsors: 1 };
      }
      if (op === "count") return 1;
      return null;
    });

    await expect(addSponsorToEvent("event_a", { ...signup, tierId: "tier_g" })).rejects.toThrow(
      /sold out/,
    );
    expect(writes).toEqual([]);
  });

  it("addSponsorToEvent attaches a tier that belongs to this event", async () => {
    setReadHandler((model, op) => {
      if (model === "sponsorTier") {
        return { id: "tier_a", eventId: "event_a", name: "Gold", maxSponsors: null };
      }
      if (op === "count") return 0;
      return null;
    });

    await addSponsorToEvent("event_a", { ...signup, tierId: "tier_a" });
    expect(writes.some((write) => write.model === "eventSponsor" && write.op === "create")).toBe(true);
  });

  it("claimCompTicket does not register when the token's event is not the slug's event", async () => {
    await expect(
      claimCompTicket({
        claimToken: "a".repeat(43),
        eventSlug: "summit-a",
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@northwind.co",
      }),
    ).rejects.toThrow(/invalid/i);
    expect(writes).toEqual([]);
    expect(createRegistration).not.toHaveBeenCalled();
  });

  it("createTier writes the caller's event id onto the new row", async () => {
    await createTier("event_a", {
      name: "Silver",
      price: 100,
      description: null,
    });
    expect(writes).toEqual([
      expect.objectContaining({
        model: "sponsorTier",
        op: "create",
        args: expect.objectContaining({
          data: expect.objectContaining({ eventId: "event_a", name: "Silver" }),
        }),
      }),
    ]);
  });
});

describe("offer and asset ids are strings before they reach Prisma (#418)", () => {
  function idOf(args: unknown): unknown {
    return (args as { where?: { id?: unknown } } | undefined)?.where?.id;
  }

  // A Prisma operator object matches a row. Without a string check the same
  // object is then used in deleteMany/updateMany, which matches every id.
  function matchOperatorObject(_model: string, op: string, args: unknown): unknown {
    const id = idOf(args);
    if (id !== null && typeof id === "object" && (op === "findFirst" || op === "findFirstOrThrow")) {
      return { id: "matched-by-operator" };
    }
    return null;
  }

  const filter = { not: "" } as unknown as string;

  it("deleteOffer rejects a filter object before deleteMany", async () => {
    setReadHandler(matchOperatorObject);
    await expect(deleteOffer("event_a", filter)).rejects.toThrow(/required/i);
    expect(writes).toEqual([]);
  });

  it("deleteAsset rejects a filter object before deleteMany", async () => {
    setReadHandler(matchOperatorObject);
    await expect(deleteAsset("event_a", filter)).rejects.toThrow(/required/i);
    expect(writes).toEqual([]);
  });

  it("updateOffer rejects a filter object before updateMany", async () => {
    setReadHandler(matchOperatorObject);
    await expect(updateOffer("event_a", filter, { title: "Paper" })).rejects.toThrow(/required/i);
    expect(writes).toEqual([]);
  });

  it.each([
    ["deleteOffer", (id: string) => deleteOffer("event_a", id)],
    ["deleteAsset", (id: string) => deleteAsset("event_a", id)],
    ["updateOffer", (id: string) => updateOffer("event_a", id, { title: "Paper" })],
  ] as const)("%s rejects an empty id before lookup", async (_name, run) => {
    setReadHandler(() => {
      throw new Error("lookup ran");
    });
    await expect(run("")).rejects.toThrow(/required/i);
    expect(writes).toEqual([]);
  });

  it("deleteOffer still deletes one string id", async () => {
    setReadHandler((model, _op, args) => {
      if (model === "virtualBoothOffer" && idOf(args) === "offer_a") return { id: "offer_a" };
      return null;
    });
    await expect(deleteOffer("event_a", "offer_a")).resolves.toMatchObject({ id: "offer_a" });
    expect(writes).toEqual([
      expect.objectContaining({
        model: "virtualBoothOffer",
        op: "deleteMany",
        args: {
          where: { id: "offer_a", booth: { eventSponsor: { eventId: "event_a" } } },
        },
      }),
    ]);
  });
});

describe("sponsorship export census (#411)", () => {
  // Cover the core, comp-pass and physical booth command modules.
  const source = [
    readFileSync("src/lib/services/sponsorship.ts", "utf8"),
    readFileSync("src/lib/services/sponsor-passes.ts", "utf8"),
    readFileSync("src/lib/services/sponsor-booths.ts", "utf8"),
  ].join("\n");
  const exported = [...source.matchAll(/export async function (\w+)/g)].map((match) => match[1]!);

  function signatureOf(name: string): string {
    const start = source.indexOf(`export async function ${name}`);
    const open = source.indexOf("(", start);
    let depth = 0;
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === "(") depth += 1;
      else if (source[i] === ")") {
        depth -= 1;
        if (depth === 0) return source.slice(open, i + 1);
      }
    }
    throw new Error(`no signature for ${name}`);
  }

  it("names every async export, and only the documented exceptions omit eventId", () => {
    const missing = exported.filter((name) => !signatureOf(name).includes("eventId"));
    // Both allocation entry points carry eventId in the same validated input schema.
    expect(missing.sort()).toEqual(["allocateCompTickets", "allocateCompTicketsWithClient", "claimCompTicket", "sponsorForUser"]);
    expect(exported).toHaveLength(43);
    expect(source).toContain("eventId: z.string().min(1)");
    expect(source).toContain("where: { claimTokenHash: tokenHash, eventId: event.id }");
    expect(source).toContain(
      "Not event-scoped: Sponsor is a company record shared across events, and linking a Clerk account\n" +
        " * must work before the caller has chosen an event. Require an explicit persisted account binding\n" +
        " * and a current contact email; contact creation alone never grants portal or disclosure access."
    );
  });
});

it("injected allocation rejects a foreign sponsor even when its allotment has space", async () => {
  setReadHandler((model, op, args) => model === "sponsorCompTicket" && op === "findMany" ? [] : defaultRead(model, op, args));
  const result = await allocateCompTicketsWithClient(prismaProxy as Parameters<typeof allocateCompTicketsWithClient>[0], {
    eventId: "event_a", eventSponsorId: "es_b", ticketTypeId: "tt_b", count: 1,
  }).catch(error => error);
  expect(writes).toEqual([]);
  expect(result).toMatchObject({ message: "Sponsorship not found for this event." });
});
