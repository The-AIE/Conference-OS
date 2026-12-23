/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  getPublicTicketRemainingCounts: vi.fn(),
  registrationGroupBy: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: { groupBy: mocks.registrationGroupBy },
  },
}));

vi.mock("@/lib/public-ticket-remaining", () => ({
  getPublicTicketRemainingCounts: mocks.getPublicTicketRemainingCounts,
}));

import type { HomeRenderContext } from "@/components/homepage-renderers";
import {
  loadTicketsData,
  parseTicketsConfig,
  renderTickets,
} from "@/components/homepage/tickets";
import {
  loadHomepageSectionData,
  SECTION_DATA_LOADERS,
} from "@/lib/homepage-section-data";
import { publicCatalogTicketTypeWhere } from "@/lib/public-tickets";

const NOW = new Date("2026-01-15T12:00:00.000Z");
const LOADER_ARGS = {
  orgId: "must-not-widen-the-event-scope",
  featuredEventId: "featured-event",
};

function ticket(overrides: Record<string, unknown> = {}) {
  return {
    id: "general",
    price: 2500,
    quantity: 10,
    name: "General admission",
    publishRemainingCount: false,
    isComped: false,
    isScholarship: false,
    saleStartsAt: null,
    saleEndsAt: null,
    tierGroup: null,
    tierOrder: null,
    tierProgressionRule: null,
    ...overrides,
  };
}

function event(ticketTypes: ReturnType<typeof ticket>[], overrides = {}) {
  return {
    externalTicketUrl: null,
    timezone: "America/New_York",
    ticketTypes,
    ...overrides,
  };
}

function context(ticketPublication: unknown): HomeRenderContext {
  return {
    sectionData: { ticketPublication },
  } as unknown as HomeRenderContext;
}

function markup(
  ticketPublication: unknown,
  config: Record<string, unknown>,
): string {
  const node = renderTickets(context(ticketPublication), config);
  return node == null
    ? ""
    : renderToStaticMarkup(createElement("div", null, node));
}

describe("TICKETS fail-closed config and SSR renderer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("requires an explicit own true boolean and ignores unknown keys", () => {
    expect(parseTicketsConfig({})).toBeNull();
    expect(
      parseTicketsConfig({
        publishFloorPrice: false,
        publishOnSaleDate: false,
        marketingHeadline: "must not become public copy",
      }),
    ).toBeNull();
    expect(
      parseTicketsConfig({
        publishFloorPrice: "true",
        publishOnSaleDate: 1,
      }),
    ).toBeNull();
    expect(
      parseTicketsConfig({
        publishFloorPrice: true,
        ignored: "safe to ignore",
      }),
    ).toEqual({ publishFloorPrice: true, publishOnSaleDate: false });
    expect(parseTicketsConfig({ publishOnSaleDate: true })).toEqual({
      publishFloorPrice: false,
      publishOnSaleDate: true,
    });
    expect(parseTicketsConfig({ publishRemainingCount: true })).toBeNull();

    const inherited = Object.create({ publishFloorPrice: true });
    expect(parseTicketsConfig(inherited)).toBeNull();
  });

  it("contains throwing config access and fails closed without partial opt-in", () => {
    const config = new Proxy(
      { publishFloorPrice: true, publishOnSaleDate: true },
      {
        getOwnPropertyDescriptor() {
          throw new Error("private config trap detail");
        },
      },
    );

    expect(() => parseTicketsConfig(config)).not.toThrow();
    expect(parseTicketsConfig(config)).toBeNull();
  });

  it("renders only independently opted-in, present claims in semantic no-JS markup", () => {
    const data = {
      floorPriceCents: 1234,
      onSaleDate: "2026-02-01T01:00:00.000Z",
      timezone: "America/Los_Angeles",
    };

    const both = markup(data, {
      publishFloorPrice: true,
      publishOnSaleDate: true,
    });
    const headingId = both.match(/<section aria-labelledby="([^"]+)"/)?.[1];
    expect(headingId).toBeTruthy();
    expect(both).toContain(`<h2 id="${headingId}"`);
    expect(both).toContain("<dl");
    expect(both).toContain("<dt");
    expect(both).toContain("<dd");
    expect(both).toContain("Starting ticket price");
    expect(both).toContain("$12.34");
    expect(both).toContain("Ticket sales open");
    expect(both).toContain("January 31, 2026");
    expect(both).toContain(
      '<time dateTime="2026-02-01T01:00:00.000Z">January 31, 2026</time>',
    );

    const priceOnly = markup(data, { publishFloorPrice: true });
    expect(priceOnly).toContain("$12.34");
    expect(priceOnly).not.toContain("January 31, 2026");

    const dateOnly = markup(data, { publishOnSaleDate: true });
    expect(dateOnly).toContain("January 31, 2026");
    expect(dateOnly).not.toContain("$12.34");
  });

  it("renders approved per-tier scarcity copy only for explicit verified rows", () => {
    const remainingCounts = [
      {
        ticketTypeId: "general",
        ticketTypeName: "General admission",
        publishRemainingCount: true,
        remaining: 4,
        quantity: 100,
      },
      {
        ticketTypeId: "vip",
        ticketTypeName: "VIP",
        publishRemainingCount: true,
        remaining: 1,
        quantity: 20,
      },
    ];

    const rendered = markup({ remainingCounts }, {});
    expect(rendered).toContain("General admission");
    expect(rendered).toContain("Only 4 left");
    expect(rendered).toContain("VIP");
    expect(rendered).toContain("Only 1 left");
    expect(rendered).not.toContain("general");

    expect(
      markup(
        {
          remainingCounts: [
            { ...remainingCounts[0], publishRemainingCount: false },
          ],
        },
        {},
      ),
    ).toBe("");
    expect(
      markup(
        {
          remainingCounts: [
            { ...remainingCounts[0], publishRemainingCount: "true" },
          ],
        },
        {},
      ),
    ).toBe("");
  });

  it("preserves prior output exactly when remaining counts are absent or suppressed", () => {
    const publication = {
      floorPriceCents: 1234,
      onSaleDate: "2026-02-01T01:00:00.000Z",
      timezone: "America/Los_Angeles",
    };
    const existing = markup(publication, {
      publishFloorPrice: true,
      publishOnSaleDate: true,
    });

    expect(
      markup(publication, {
        publishFloorPrice: true,
        publishOnSaleDate: true,
        publishRemainingCount: false,
      }),
    ).toBe(existing);
    expect(
      markup(
        { ...publication, remainingCounts: [] },
        {
          publishFloorPrice: true,
          publishOnSaleDate: true,
          publishRemainingCount: true,
        },
      ),
    ).toBe(existing);
  });

  it("fails closed for plentiful, malformed, and hostile count packets", () => {
    const candidates: unknown[] = [
      {},
      { remainingCounts: "private" },
      {
        remainingCounts: [
          {
            ticketTypeId: "plentiful",
            ticketTypeName: "Plentiful",
            publishRemainingCount: true,
            remaining: 90,
            quantity: 100,
          },
        ],
      },
      {
        remainingCounts: [
          {
            ticketTypeId: "negative",
            ticketTypeName: "Negative",
            publishRemainingCount: true,
            remaining: -1,
            quantity: 100,
          },
          {
            ticketTypeId: "fraction",
            ticketTypeName: "Fraction",
            publishRemainingCount: true,
            remaining: 1.5,
            quantity: 100,
          },
          {
            ticketTypeId: "overflow",
            ticketTypeName: "Overflow",
            publishRemainingCount: true,
            remaining: 101,
            quantity: 100,
          },
          {
            ticketTypeId: "blank-name",
            ticketTypeName: "   ",
            publishRemainingCount: true,
            remaining: 1,
            quantity: 100,
          },
        ],
      },
    ];
    for (const candidate of candidates) {
      expect(markup(candidate, {})).toBe("");
    }

    const hostileRow = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error("private row trap detail");
        },
      },
    );
    expect(() =>
      markup(
        { remainingCounts: [hostileRow] },
        {},
      ),
    ).not.toThrow();
    expect(
      markup(
        { remainingCounts: [hostileRow] },
        {},
      ),
    ).toBe("");

    const hostileArray = new Proxy([], {
      getOwnPropertyDescriptor() {
        throw new Error("private array trap detail");
      },
    });
    expect(() =>
      markup(
        { remainingCounts: hostileArray },
        {},
      ),
    ).not.toThrow();
    expect(
      markup(
        { remainingCounts: hostileArray },
        {},
      ),
    ).toBe("");
  });

  it("returns null when opt-in data is absent, stale, unsafe, or hostile", () => {
    const priceCandidates = [
      {},
      { floorPriceCents: -1 },
      { floorPriceCents: 1.5 },
      { floorPriceCents: Number.MAX_SAFE_INTEGER + 1 },
      { floorPriceCents: "14900" },
    ];
    for (const candidate of priceCandidates) {
      expect(markup(candidate, { publishFloorPrice: true })).toBe("");
    }

    expect(
      markup(
        {
          onSaleDate: "2026-01-15T12:00:00.000Z",
          timezone: "America/New_York",
        },
        { publishOnSaleDate: true },
      ),
    ).toBe("");
    expect(
      markup(
        {
          onSaleDate: "2026-02-01T12:00:00.000Z",
          timezone: "Not/A_Timezone",
        },
        { publishOnSaleDate: true },
      ),
    ).toBe("");

    const hostile = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error("private publication trap detail");
        },
      },
    );
    expect(() => markup(hostile, { publishFloorPrice: true })).not.toThrow();
    expect(markup(hostile, { publishFloorPrice: true })).toBe("");
    expect(
      renderTickets({} as HomeRenderContext, { publishFloorPrice: true }),
    ).toBeNull();
  });

  it("contains no tenant values, scarcity, CTA, or fallback pricing copy", () => {
    const source = readFileSync(
      join(process.cwd(), "src/components/homepage/tickets.tsx"),
      "utf8",
    );

    expect(source).toContain("publicCatalogTicketTypeWhere()");
    expect(source).toContain("getTicketInventoryCounts(");
    expect(source).toContain("annotatePublicTicketsWithLadders(");
    expect(source).toContain("formatCentsUsd(");
    expect(source).toContain("formatEventDateInTimeZone(");
    expect(source).toContain("getPublicTicketRemainingCounts(");
    expect(source).toContain("formatPublishedTicketRemainingLabel(");
    expect(source).not.toMatch(/All Things AI|\bATA\b|\$149/i);
    expect(source).not.toMatch(/["'`]Only \d+ (?:tickets?|spots?) left["'`]/i);
    expect(source).not.toMatch(/<a\b|<Link\b|href=/);
    expect(source).not.toContain(".sold");
    expect(source).not.toMatch(/DEFAULT.*(PRICE|DATE|TICKET)/);
  });
});

describe("TICKETS featured-event loader", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.resetAllMocks();
    mocks.getPublicTicketRemainingCounts.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not read when the event or explicit publication request is absent", async () => {
    await expect(
      loadTicketsData({ ...LOADER_ARGS, featuredEventId: null }, [
        { publishFloorPrice: true },
      ]),
    ).resolves.toEqual({});
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.getPublicTicketRemainingCounts).not.toHaveBeenCalled();
    expect(mocks.registrationGroupBy).not.toHaveBeenCalled();
  });

  it("preserves default, false, malformed, and unavailable-count loader parity", async () => {
    await expect(loadTicketsData(LOADER_ARGS, [])).resolves.toEqual({});
    await expect(
      loadTicketsData(LOADER_ARGS, [
        { publishFloorPrice: false, publishOnSaleDate: false },
        { publishFloorPrice: "true", unknown: true },
      ]),
    ).resolves.toEqual({});
    await expect(
      loadTicketsData(LOADER_ARGS, [
        new Proxy(
          {},
          {
            getOwnPropertyDescriptor() {
              throw new Error("private config detail");
            },
          },
        ),
      ]),
    ).resolves.toEqual({});

    expect(mocks.getPublicTicketRemainingCounts).toHaveBeenCalledTimes(3);
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationGroupBy).not.toHaveBeenCalled();
  });

  it("requires organization scope before requesting canonical remaining counts", async () => {
    await expect(
      loadTicketsData(
        { ...LOADER_ARGS, orgId: null },
        [],
      ),
    ).resolves.toEqual({});

    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.getPublicTicketRemainingCounts).not.toHaveBeenCalled();
    expect(mocks.registrationGroupBy).not.toHaveBeenCalled();
  });

  it("uses the canonical public filter and featured-event scope only", async () => {
    mocks.eventFindUnique.mockResolvedValue(event([]));

    await expect(
      loadTicketsData(LOADER_ARGS, [{ publishOnSaleDate: true }]),
    ).resolves.toEqual({});

    expect(mocks.eventFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { id: "featured-event", AND: [publicEventListingWhere()] },
      select: {
        externalTicketUrl: true,
        timezone: true,
        ticketTypes: {
          where: publicCatalogTicketTypeWhere(),
          orderBy: [
            { tierGroup: "asc" },
            { tierOrder: "asc" },
            { createdAt: "asc" },
          ],
          select: {
            id: true,
            name: true,
            price: true,
            quantity: true,
            publishRemainingCount: true,
            isComped: true,
            isScholarship: true,
            saleStartsAt: true,
            saleEndsAt: true,
            tierGroup: true,
            tierOrder: true,
            tierProgressionRule: true,
          },
        },
      },
    });
    expect(JSON.stringify(mocks.eventFindUnique.mock.calls)).not.toContain(
      "must-not-widen-the-event-scope",
    );
  });

  it("suppresses native publication for any configured external-ticket value", async () => {
    mocks.eventFindUnique.mockResolvedValue(
      event([ticket()], { externalTicketUrl: "legacy-invalid-external-value" }),
    );
    mocks.registrationGroupBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    await expect(
      loadTicketsData(LOADER_ARGS, [
        { publishFloorPrice: true, publishOnSaleDate: true },
      ]),
    ).resolves.toEqual({});
    expect(mocks.registrationGroupBy).not.toHaveBeenCalled();
    expect(mocks.getPublicTicketRemainingCounts).not.toHaveBeenCalled();
  });

  it("projects only canonical counts for explicitly opted-in public tier metadata", async () => {
    mocks.eventFindUnique.mockResolvedValue(
      event([
        ticket({
          id: "general",
          name: "General admission",
          publishRemainingCount: true,
          quantity: 100,
        }),
        ticket({
          id: "organizer-opt-out",
          name: "Organizer opt-out",
          publishRemainingCount: false,
          quantity: 10,
        }),
        ticket({
          id: "no-canonical-count",
          name: "No canonical count",
          publishRemainingCount: true,
          quantity: 10,
        }),
        ticket({
          id: "comp-private",
          name: "Comp private",
          publishRemainingCount: true,
          isComped: true,
          quantity: 10,
        }),
        ticket({
          id: "scholarship-private",
          name: "Scholarship private",
          publishRemainingCount: true,
          isScholarship: true,
          quantity: 10,
        }),
      ]),
    );
    mocks.getPublicTicketRemainingCounts.mockResolvedValue([
      { ticketTypeId: "general", remaining: 4 },
      { ticketTypeId: "organizer-opt-out", remaining: 1 },
      { ticketTypeId: "comp-private", remaining: 1 },
      { ticketTypeId: "scholarship-private", remaining: 1 },
      { ticketTypeId: "unknown-or-private", remaining: 1 },
    ]);

    await expect(
      loadTicketsData(LOADER_ARGS, []),
    ).resolves.toEqual({
      ticketPublication: {
        remainingCounts: [
          {
            ticketTypeId: "general",
            ticketTypeName: "General admission",
            publishRemainingCount: true,
            remaining: 4,
            quantity: 100,
          },
        ],
      },
    });

    expect(mocks.getPublicTicketRemainingCounts).toHaveBeenCalledTimes(1);
    expect(mocks.getPublicTicketRemainingCounts).toHaveBeenCalledWith({
      organizationId: "must-not-widen-the-event-scope",
      eventId: "featured-event",
    });
    expect(mocks.registrationGroupBy).not.toHaveBeenCalled();
  });

  it("suppresses unsafe canonical values without independently recomputing inventory", async () => {
    mocks.eventFindUnique.mockResolvedValue(
      event([
        ticket({
          id: "overflow",
          name: "Overflow",
          publishRemainingCount: true,
          quantity: 10,
        }),
        ticket({
          id: "fraction",
          name: "Fraction",
          publishRemainingCount: true,
          quantity: 10,
        }),
        ticket({
          id: "negative",
          name: "Negative",
          publishRemainingCount: true,
          quantity: 10,
        }),
      ]),
    );
    mocks.getPublicTicketRemainingCounts.mockResolvedValue([
      { ticketTypeId: "overflow", remaining: 11 },
      { ticketTypeId: "fraction", remaining: 1.5 },
      { ticketTypeId: "negative", remaining: -1 },
      { ticketTypeId: "", remaining: 1 },
    ]);

    await expect(
      loadTicketsData(LOADER_ARGS, []),
    ).resolves.toEqual({});
    expect(mocks.registrationGroupBy).not.toHaveBeenCalled();
  });

  it("fails count service errors closed while preserving existing price output", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.eventFindUnique.mockResolvedValue(
      event([
        ticket({
          id: "general",
          name: "General admission",
          publishRemainingCount: true,
          price: 2500,
        }),
      ]),
    );
    mocks.registrationGroupBy.mockResolvedValue([]);
    mocks.getPublicTicketRemainingCounts.mockRejectedValue(
      new Error("private service failure detail"),
    );

    await expect(
      loadTicketsData(LOADER_ARGS, [
        { publishFloorPrice: true, publishRemainingCount: true },
      ]),
    ).resolves.toEqual({ ticketPublication: { floorPriceCents: 2500 } });

    const lines = warn.mock.calls.flat().map(String).join("\n");
    expect(lines).toContain("remaining");
    expect(lines).not.toContain("private service failure detail");
  });

  it("uses live sold and hold inventory plus ladder status for the floor", async () => {
    const rows = [
      ticket({
        id: "ladder-active-expensive",
        price: 5000,
        tierGroup: "general",
        tierOrder: 1,
        tierProgressionRule: "SOLD_OUT",
      }),
      ticket({
        id: "ladder-locked-cheap",
        price: 1000,
        tierGroup: "general",
        tierOrder: 2,
        tierProgressionRule: "SOLD_OUT",
      }),
      ticket({ id: "available", price: 2500 }),
      ticket({ id: "sold-out-cheap", price: 300, quantity: 1 }),
      ticket({ id: "held-cheap", price: 400, quantity: 1 }),
      ticket({ id: "comp", price: 1, isComped: true }),
      ticket({ id: "scholarship", price: 2, isScholarship: true }),
    ];
    mocks.eventFindUnique.mockResolvedValue(event(rows));
    mocks.registrationGroupBy
      .mockResolvedValueOnce([
        { ticketTypeId: "sold-out-cheap", _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([
        { ticketTypeId: "held-cheap", _count: { _all: 1 } },
      ]);

    await expect(
      loadTicketsData(LOADER_ARGS, [{ publishFloorPrice: true }]),
    ).resolves.toEqual({ ticketPublication: { floorPriceCents: 2500 } });

    expect(mocks.registrationGroupBy).toHaveBeenCalledTimes(2);
    const groupByCalls = mocks.registrationGroupBy.mock.calls.map(
      ([argument]) => argument,
    );
    expect(
      groupByCalls.every((call) => call.where.eventId === "featured-event"),
    ).toBe(true);
    expect(
      groupByCalls.every((call) =>
        call.where.ticketTypeId.in.includes("held-cheap"),
      ),
    ).toBe(true);
    expect(groupByCalls.some((call) => call.where.status === "PENDING")).toBe(
      true,
    );
    expect(
      groupByCalls.some((call) => Array.isArray(call.where.status?.in)),
    ).toBe(true);
  });

  it("returns no floor when every canonical row is unavailable", async () => {
    mocks.eventFindUnique.mockResolvedValue(
      event([ticket({ id: "held", price: 1000, quantity: 1 })]),
    );
    mocks.registrationGroupBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ticketTypeId: "held", _count: { _all: 1 } }]);

    await expect(
      loadTicketsData(LOADER_ARGS, [{ publishFloorPrice: true }]),
    ).resolves.toEqual({});
  });

  it("suppresses a future sale date when another canonical tier is currently purchasable", async () => {
    mocks.eventFindUnique.mockResolvedValue(
      event([
        ticket({ id: "on-sale", price: 2500 }),
        ticket({
          id: "later",
          price: 1000,
          saleStartsAt: new Date("2026-02-01T01:00:00.000Z"),
        }),
      ]),
    );
    mocks.registrationGroupBy.mockResolvedValue([]);

    await expect(
      loadTicketsData(LOADER_ARGS, [
        { publishFloorPrice: true, publishOnSaleDate: true },
      ]),
    ).resolves.toEqual({ ticketPublication: { floorPriceCents: 2500 } });
  });

  it("does not roll a date-only claim forward after ticket sales open", async () => {
    const firstStart = new Date("2026-02-01T01:00:00.000Z");
    mocks.eventFindUnique.mockResolvedValue(
      event([
        ticket({ id: "first", saleStartsAt: firstStart }),
        ticket({
          id: "later",
          saleStartsAt: new Date("2026-03-01T01:00:00.000Z"),
        }),
      ]),
    );
    mocks.registrationGroupBy.mockResolvedValue([]);

    await expect(
      loadTicketsData(LOADER_ARGS, [{ publishOnSaleDate: true }]),
    ).resolves.toEqual({
      ticketPublication: {
        onSaleDate: firstStart.toISOString(),
        timezone: "America/New_York",
      },
    });

    vi.setSystemTime(new Date("2026-02-02T12:00:00.000Z"));
    await expect(
      loadTicketsData(LOADER_ARGS, [{ publishOnSaleDate: true }]),
    ).resolves.toEqual({});
    expect(mocks.registrationGroupBy).toHaveBeenCalledTimes(4);
  });

  it("retires date-only and combined claims after an opened tier sells out", async () => {
    const occupied = [{ ticketTypeId: "opened", _count: { _all: 1 } }];
    mocks.eventFindUnique.mockResolvedValue(
      event([
        ticket({
          id: "opened",
          quantity: 1,
          saleStartsAt: new Date("2026-01-01T00:00:00.000Z"),
          saleEndsAt: new Date("2026-01-10T00:00:00.000Z"),
        }),
        ticket({
          id: "later",
          saleStartsAt: new Date("2026-02-01T00:00:00.000Z"),
        }),
      ]),
    );
    mocks.registrationGroupBy
      .mockResolvedValueOnce(occupied)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(occupied)
      .mockResolvedValueOnce([]);

    await expect(
      loadTicketsData(LOADER_ARGS, [{ publishOnSaleDate: true }]),
    ).resolves.toEqual({});
    await expect(
      loadTicketsData(LOADER_ARGS, [
        { publishFloorPrice: true, publishOnSaleDate: true },
      ]),
    ).resolves.toEqual({});
    expect(mocks.registrationGroupBy).toHaveBeenCalledTimes(4);
  });

  it("retires date-only and combined claims after an opened tier is fully held", async () => {
    const held = [{ ticketTypeId: "opened", _count: { _all: 1 } }];
    mocks.eventFindUnique.mockResolvedValue(
      event([
        ticket({
          id: "opened",
          quantity: 1,
          saleStartsAt: new Date("2026-01-01T00:00:00.000Z"),
        }),
        ticket({
          id: "later",
          saleStartsAt: new Date("2026-02-01T00:00:00.000Z"),
        }),
      ]),
    );
    mocks.registrationGroupBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(held)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(held);

    await expect(
      loadTicketsData(LOADER_ARGS, [{ publishOnSaleDate: true }]),
    ).resolves.toEqual({});
    await expect(
      loadTicketsData(LOADER_ARGS, [
        { publishFloorPrice: true, publishOnSaleDate: true },
      ]),
    ).resolves.toEqual({});
    expect(mocks.registrationGroupBy).toHaveBeenCalledTimes(4);
  });

  it("rejects future starts whose sale window is ended or impossible", async () => {
    mocks.eventFindUnique.mockResolvedValue(
      event([
        ticket({
          id: "already-ended",
          saleStartsAt: new Date("2026-02-01T01:00:00.000Z"),
          saleEndsAt: new Date("2026-01-14T01:00:00.000Z"),
        }),
        ticket({
          id: "ends-at-start",
          saleStartsAt: new Date("2026-02-02T01:00:00.000Z"),
          saleEndsAt: new Date("2026-02-02T01:00:00.000Z"),
        }),
        ticket({
          id: "ends-before-start",
          saleStartsAt: new Date("2026-02-03T01:00:00.000Z"),
          saleEndsAt: new Date("2026-02-02T01:00:00.000Z"),
        }),
      ]),
    );
    mocks.registrationGroupBy.mockResolvedValue([]);

    await expect(
      loadTicketsData(LOADER_ARGS, [{ publishOnSaleDate: true }]),
    ).resolves.toEqual({});
  });

  it("publishes only the earliest strictly future public-catalog sale date", async () => {
    const earliest = new Date("2026-02-01T01:00:00.000Z");
    mocks.eventFindUnique.mockResolvedValue(
      event(
        [
          ticket({
            id: "later",
            saleStartsAt: new Date("2026-03-01T00:00:00Z"),
          }),
          ticket({ id: "earliest", saleStartsAt: earliest }),
          ticket({
            id: "comp-earlier",
            isComped: true,
            saleStartsAt: new Date("2026-01-20T00:00:00Z"),
          }),
          ticket({
            id: "scholarship-earlier",
            isScholarship: true,
            saleStartsAt: new Date("2026-01-21T00:00:00Z"),
          }),
        ],
        { timezone: "America/Los_Angeles" },
      ),
    );
    mocks.registrationGroupBy.mockResolvedValue([]);

    await expect(
      loadTicketsData(LOADER_ARGS, [{ publishOnSaleDate: true }]),
    ).resolves.toEqual({
      ticketPublication: {
        onSaleDate: earliest.toISOString(),
        timezone: "America/Los_Angeles",
      },
    });
    expect(mocks.registrationGroupBy).toHaveBeenCalledTimes(2);
  });

  it.each(["P2021", "P2022"])(
    "sanitizes and degrades unavailable storage code %s",
    async (code) => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      mocks.eventFindUnique.mockRejectedValue({
        code,
        message: "private database detail must never be logged",
      });

      await expect(
        loadTicketsData(LOADER_ARGS, [{ publishFloorPrice: true }]),
      ).resolves.toEqual({});
      expect(warn).toHaveBeenCalledTimes(1);
      const lines = warn.mock.calls.flat().map(String).join("\n");
      expect(lines).toContain(code);
      expect(lines).not.toContain("private database detail");
    },
  );

  it("is registered and lets the aggregate isolate an unexpected rejection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.eventFindUnique.mockRejectedValue(
      new Error("private unexpected ticket failure"),
    );

    expect(SECTION_DATA_LOADERS.TICKETS).toBe(loadTicketsData);
    const result = await loadHomepageSectionData(
      [
        { type: "TICKETS", config: { publishFloorPrice: true } },
        { type: "HERO", config: {} },
      ],
      LOADER_ARGS,
      {
        TICKETS: loadTicketsData,
        HERO: async () => ({ healthy: true }),
      },
    );

    expect(result).toEqual({ healthy: true });
    const lines = warn.mock.calls.flat().map(String).join("\n");
    expect(lines).toContain("TICKETS");
    expect(lines).not.toContain("private unexpected ticket failure");
  });
});
