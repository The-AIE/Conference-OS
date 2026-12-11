/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1956: update_event_page_config / update_event_travel_content MCP tools.
 * Proves PATCH-merge semantics, that validation is the *same code* the
 * organizer server action runs (parity cases), the updatedAt concurrency
 * guard, and that every rejection happens before any write.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "@/lib/mcp-acl";

type ConfigRow = {
  id: string;
  eventId: string;
  sections: unknown;
  heroHeadline: string | null;
  heroSubhead: string | null;
  heroCtaLabel: string | null;
  heroCtaHref: string | null;
  aboutBody: string | null;
  logoUrl: string | null;
  heroImageUrl: string | null;
  heroVideoUrl: string | null;
  heroPosterUrl: string | null;
  accentColor: string | null;
  travelContent: unknown;
  createdAt: Date;
  updatedAt: Date;
};

const { store, mocks } = vi.hoisted(() => {
  const store = {
    config: null as ConfigRow | null,
    eventExists: true,
  };
  return {
    store,
    mocks: {
      eventFindUnique: vi.fn(),
      eventUpdate: vi.fn(),
      configFindUnique: vi.fn(),
      configFindUniqueOrThrow: vi.fn(),
      configUpdateMany: vi.fn(),
      configCreate: vi.fn(),
      configUpsert: vi.fn(),
      sectionDeleteMany: vi.fn(),
      sectionCreateMany: vi.fn(),
      auditLogCreate: vi.fn(),
      requireAdmin: vi.fn(),
      revalidatePath: vi.fn(),
    },
  };
});

vi.mock("@/lib/db", () => {
  const client = {
    event: { findUnique: mocks.eventFindUnique, update: mocks.eventUpdate },
    eventPageConfig: {
      findUnique: mocks.configFindUnique,
      findUniqueOrThrow: mocks.configFindUniqueOrThrow,
      updateMany: mocks.configUpdateMany,
      create: mocks.configCreate,
      upsert: mocks.configUpsert,
    },
    eventPageSection: {
      deleteMany: mocks.sectionDeleteMany,
      createMany: mocks.sectionCreateMany,
    },
    auditLog: { create: mocks.auditLogCreate },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(client),
  };
  return { prisma: client };
});
vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import {
  updateEventPageConfigTool,
  updateEventTravelContentTool,
} from "../../src/lib/mcp-tools/handlers";
import { updateEventPageConfig as adminUpdateEventPageConfig } from "../../src/app/(admin)/organizer/events/[slug]/settings/actions/event-page";
import { updateEventTravelContent as adminUpdateEventTravelContent } from "../../src/app/(admin)/organizer/events/[slug]/settings/actions/travel";
import {
  EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE,
  EVENT_TRAVEL_CONTENT_CONFLICT_MESSAGE,
} from "../../src/lib/event-page-config-write";
import { normalizeTravelContentForSave } from "@/lib/event-travel-content";
import { travelResult } from "../../src/app/(admin)/organizer/events/[slug]/settings/settings-adapters";

const EVENT_ID = "event-1";
const T0 = new Date("2026-09-01T12:00:00.000Z");
const T1 = new Date("2026-09-02T12:00:00.000Z");

const ctx: McpAuthContext = {
  keyId: "key_event_1",
  eventId: EVENT_ID,
  scopes: ["mcp"],
  role: "event_admin",
};

function seedConfig(overrides: Partial<ConfigRow> = {}) {
  store.config = {
    id: "cfg-1",
    eventId: EVENT_ID,
    sections: null,
    heroHeadline: "Old headline",
    heroSubhead: null,
    heroCtaLabel: null,
    heroCtaHref: null,
    aboutBody: null,
    logoUrl: null,
    heroImageUrl: "https://cdn.example.com/hero.jpg",
    heroVideoUrl: null,
    heroPosterUrl: null,
    accentColor: "#ef8b39",
    travelContent: {
      hotels: [
        {
          id: "h1",
          name: "Marriott City Center",
          rate: "$199",
          bookingDeadline: null,
          bookingUrl: null,
          address: null,
          notes: null,
        },
      ],
      transitInfo: "Old transit",
    },
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function installPrisma() {
  mocks.eventFindUnique.mockImplementation(async () => {
    if (!store.eventExists) return null;
    return {
      id: EVENT_ID,
      slug: "example-conf-2027",
      eventType: "CONFERENCE",
      pageConfig: store.config,
      pageSections: [],
    };
  });
  mocks.configFindUnique.mockImplementation(async () =>
    store.config ? { updatedAt: store.config.updatedAt } : null
  );
  mocks.configUpdateMany.mockImplementation(
    async ({
      where,
      data,
    }: {
      where: { eventId: string; updatedAt: Date };
      data: Record<string, unknown>;
    }) => {
      if (
        !store.config ||
        store.config.updatedAt.getTime() !== where.updatedAt.getTime()
      ) {
        return { count: 0 };
      }
      store.config = { ...store.config, ...data, updatedAt: T1 } as ConfigRow;
      return { count: 1 };
    }
  );
  mocks.configFindUniqueOrThrow.mockImplementation(async () => store.config);
  mocks.configCreate.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      store.config = {
        id: "cfg-new",
        travelContent: null,
        createdAt: T1,
        updatedAt: T1,
        ...(data as Partial<ConfigRow>),
      } as ConfigRow;
      return store.config;
    }
  );
  mocks.configUpsert.mockImplementation(
    async ({ update }: { update: { travelContent: unknown } }) => {
      if (store.config) {
        store.config = { ...store.config, travelContent: update.travelContent, updatedAt: T1 };
      } else {
        seedConfig({ travelContent: update.travelContent, updatedAt: T1 });
      }
      return { travelContent: update.travelContent, updatedAt: T1 };
    }
  );
  mocks.sectionDeleteMany.mockResolvedValue({ count: 0 });
  mocks.sectionCreateMany.mockResolvedValue({ count: 0 });
  mocks.eventUpdate.mockResolvedValue({ id: EVENT_ID });
  mocks.auditLogCreate.mockResolvedValue({ id: "audit-1" });
  mocks.requireAdmin.mockResolvedValue("admin-1");
  mocks.revalidatePath.mockReturnValue(undefined);
}

function expectNoWrite() {
  expect(mocks.sectionDeleteMany).not.toHaveBeenCalled();
  expect(mocks.sectionCreateMany).not.toHaveBeenCalled();
  expect(mocks.configUpdateMany).not.toHaveBeenCalled();
  expect(mocks.configCreate).not.toHaveBeenCalled();
  expect(mocks.configUpsert).not.toHaveBeenCalled();
  expect(mocks.eventUpdate).not.toHaveBeenCalled();
  expect(mocks.auditLogCreate).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  store.config = null;
  store.eventExists = true;
  seedConfig();
  installPrisma();
});

describe("update_event_page_config (#1956)", () => {
  it("patches one field and preserves every other existing value", async () => {
    const result = await updateEventPageConfigTool(
      { aboutBody: "  Make AI Work for You  " },
      ctx,
      EVENT_ID
    );

    expect(mocks.configUpdateMany).toHaveBeenCalledTimes(1);
    const data = mocks.configUpdateMany.mock.calls[0][0].data;
    expect(data.aboutBody).toBe("Make AI Work for You");
    expect(data.heroImageUrl).toBe("https://cdn.example.com/hero.jpg");
    expect(data.heroHeadline).toBe("Old headline");
    expect(data.accentColor).toBe("#ef8b39");
    expect(mocks.eventUpdate).not.toHaveBeenCalled();

    expect(result).toEqual(
      expect.objectContaining({
        eventId: EVENT_ID,
        aboutBody: "Make AI Work for You",
        heroImageUrl: "https://cdn.example.com/hero.jpg",
        updatedAt: T1,
      })
    );
    expect(mocks.auditLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "MCP_UPDATE_EVENT_PAGE_CONFIG",
          entityType: "event_page_config",
          diff: expect.objectContaining({ fields: ["aboutBody"] }),
        }),
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/events/example-conf-2027");
  });

  it("null clears a field explicitly", async () => {
    await updateEventPageConfigTool({ heroImageUrl: null }, ctx, EVENT_ID);
    const data = mocks.configUpdateMany.mock.calls[0][0].data;
    expect(data.heroImageUrl).toBeNull();
    expect(data.heroHeadline).toBe("Old headline");
  });

  it("rejects when no updatable field is provided, without writing", async () => {
    await expect(
      updateEventPageConfigTool({ eventId: EVENT_ID }, ctx, EVENT_ID)
    ).rejects.toThrow("No updatable event page fields provided");
    expectNoWrite();
  });

  it("rejects a non-string field value", async () => {
    await expect(
      updateEventPageConfigTool({ aboutBody: 42 }, ctx, EVENT_ID)
    ).rejects.toThrow("aboutBody must be a string or null");
    expectNoWrite();
  });

  it("rejects a bad accent color before any write", async () => {
    await expect(
      updateEventPageConfigTool({ accentColor: "orange" }, ctx, EVENT_ID)
    ).rejects.toThrow("Accent color must be a hex value like #ef8b39");
    expectNoWrite();
  });

  it("rejects a backslash site path for the hero video (SSRF guard)", async () => {
    await expect(
      updateEventPageConfigTool(
        { heroVideoUrl: "/\\evil.example/video.mp4" },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow("Hero background video URL cannot contain backslashes.");
    expectNoWrite();
  });

  it("keeps a valid site-relative hero video path as-is", async () => {
    await updateEventPageConfigTool(
      { heroVideoUrl: "/events/example-conf-2027/hero.mp4" },
      ctx,
      EVENT_ID
    );
    const data = mocks.configUpdateMany.mock.calls[0][0].data;
    expect(data.heroVideoUrl).toBe("/events/example-conf-2027/hero.mp4");
  });

  it("writes sizzle fields on Event inside the same transaction only when sent", async () => {
    await updateEventPageConfigTool(
      { sizzleVideoUrl: "https://cdn.example.com/sizzle.mp4" },
      ctx,
      EVENT_ID
    );
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: EVENT_ID },
      data: { sizzleVideoUrl: "https://cdn.example.com/sizzle.mp4" },
    });
  });

  it("applies an explicit sections list through parseSectionConfig", async () => {
    await updateEventPageConfigTool(
      { sections: [{ key: "travel", visible: false }] },
      ctx,
      EVENT_ID
    );
    const rows = mocks.sectionCreateMany.mock.calls[0][0].data as Array<{
      sectionKey: string;
      isVisible: boolean;
    }>;
    expect(rows[0]).toEqual(
      expect.objectContaining({ sectionKey: "travel", isVisible: false })
    );
    // Missing keys are appended, so the full section set is always written.
    expect(rows.length).toBeGreaterThan(1);
  });

  it("surfaces a stale expectedUpdatedAt as a conflict, without writing", async () => {
    await expect(
      updateEventPageConfigTool(
        { aboutBody: "x", expectedUpdatedAt: T1.toISOString() },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
    expect(mocks.sectionDeleteMany).not.toHaveBeenCalled();
    expect(mocks.configUpdateMany).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("creates the config row on first write when none exists", async () => {
    store.config = null;
    await updateEventPageConfigTool({ heroHeadline: "New" }, ctx, EVENT_ID);
    expect(mocks.configCreate).toHaveBeenCalledTimes(1);
    expect(mocks.configUpdateMany).not.toHaveBeenCalled();
    expect(mocks.configCreate.mock.calls[0][0].data.heroHeadline).toBe("New");
  });

  it("rejects an unknown event", async () => {
    store.eventExists = false;
    await expect(
      updateEventPageConfigTool({ aboutBody: "x" }, ctx, EVENT_ID)
    ).rejects.toThrow("Event not found");
    expectNoWrite();
  });
});

describe("MCP vs organizer page-config parity (#1956)", () => {
  const adminBase = {
    sections: [],
    heroHeadline: null,
    heroSubhead: null,
    heroCtaLabel: null,
    heroCtaHref: null,
    aboutBody: null,
    logoUrl: null,
    heroImageUrl: null,
    accentColor: null,
    expectedUpdatedAt: T0.toISOString(),
  };

  it("bad accent color: both entrypoints reject with the same message", async () => {
    const message = "Accent color must be a hex value like #ef8b39";
    await expect(
      updateEventPageConfigTool({ accentColor: "orange" }, ctx, EVENT_ID)
    ).rejects.toThrow(message);
    await expect(
      adminUpdateEventPageConfig(EVENT_ID, { ...adminBase, accentColor: "orange" })
    ).rejects.toThrow(message);
    expectNoWrite();
  });

  it("backslash hero video path: both entrypoints reject with the same message", async () => {
    const message = "Hero background video URL cannot contain backslashes.";
    await expect(
      updateEventPageConfigTool(
        { heroVideoUrl: "/\\evil.example/video.mp4" },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(message);
    await expect(
      adminUpdateEventPageConfig(EVENT_ID, {
        ...adminBase,
        heroVideoUrl: "/\\evil.example/video.mp4",
      })
    ).rejects.toThrow(message);
    expectNoWrite();
  });

  it("stale expectedUpdatedAt: both entrypoints reject with the same message", async () => {
    await expect(
      updateEventPageConfigTool(
        { aboutBody: "x", expectedUpdatedAt: T1.toISOString() },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
    await expect(
      adminUpdateEventPageConfig(EVENT_ID, {
        ...adminBase,
        expectedUpdatedAt: T1.toISOString(),
      })
    ).rejects.toThrow(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
  });
});

type WrittenTravel = {
  hotels: Array<{ name: string }>;
  transitInfo: string | null;
};

function travelWrittenViaGuard(): WrittenTravel {
  expect(mocks.configUpsert).not.toHaveBeenCalled();
  expect(mocks.configUpdateMany).toHaveBeenCalledTimes(1);
  return mocks.configUpdateMany.mock.calls[0][0].data.travelContent as WrittenTravel;
}

describe("update_event_travel_content (#1956)", () => {
  it("transit-only edit preserves existing hotel blocks, writes under the updatedAt guard, and audits", async () => {
    const result = await updateEventTravelContentTool(
      { transitInfo: "GoRaleigh route 7 stops outside the center." },
      ctx,
      EVENT_ID
    );

    const written = travelWrittenViaGuard();
    // Pinned to the snapshot the merge was computed from.
    expect(mocks.configUpdateMany.mock.calls[0][0].where).toEqual({
      eventId: EVENT_ID,
      updatedAt: T0,
    });
    expect(written.transitInfo).toBe(
      "GoRaleigh route 7 stops outside the center."
    );
    expect(written.hotels.map((h) => h.name)).toEqual(["Marriott City Center"]);
    expect(result).toEqual(
      expect.objectContaining({ eventId: EVENT_ID, updatedAt: T1 })
    );
    expect(mocks.auditLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "MCP_UPDATE_EVENT_TRAVEL_CONTENT",
          diff: expect.objectContaining({ fields: ["transitInfo"] }),
        }),
      })
    );
  });

  it("hotels-only edit preserves existing transit info", async () => {
    await updateEventTravelContentTool(
      {
        hotels: [
          { name: "Sheraton Raleigh", rate: "$179" },
          { notes: "no name → dropped by sanitizer" },
        ],
      },
      ctx,
      EVENT_ID
    );
    const written = travelWrittenViaGuard();
    expect(written.transitInfo).toBe("Old transit");
    expect(written.hotels.map((h) => h.name)).toEqual(["Sheraton Raleigh"]);
  });

  it("lost-update race (Codex r1 P1): a commit between the read and the guarded write is rejected, not undone", async () => {
    // Simulate: handler reads snapshot @T0, then another writer commits (T1)
    // before the transaction runs. The transaction must see the drift.
    mocks.eventFindUnique.mockImplementationOnce(async () => {
      const snapshot = {
        id: EVENT_ID,
        slug: "example-conf-2027",
        eventType: "CONFERENCE",
        pageConfig: { ...store.config! },
        pageSections: [],
      };
      store.config = {
        ...store.config!,
        travelContent: { hotels: [], transitInfo: "Concurrent writer's transit" },
        updatedAt: T1,
      };
      return snapshot;
    });

    await expect(
      updateEventTravelContentTool(
        { hotels: [{ name: "Sheraton Raleigh" }] },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(EVENT_TRAVEL_CONTENT_CONFLICT_MESSAGE);
    expectNoWrite();
    // The concurrent writer's value survives untouched.
    expect((store.config!.travelContent as WrittenTravel).transitInfo).toBe(
      "Concurrent writer's transit"
    );
  });

  it("explicit stale expectedUpdatedAt is a conflict with no write", async () => {
    await expect(
      updateEventTravelContentTool(
        { transitInfo: "x", expectedUpdatedAt: T1.toISOString() },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(EVENT_TRAVEL_CONTENT_CONFLICT_MESSAGE);
    expectNoWrite();
  });

  it("creates the config row on first write when none exists", async () => {
    store.config = null;
    await updateEventTravelContentTool({ transitInfo: "First" }, ctx, EVENT_ID);
    expect(mocks.configCreate).toHaveBeenCalledTimes(1);
    expect(mocks.configUpdateMany).not.toHaveBeenCalled();
    expect(mocks.configUpsert).not.toHaveBeenCalled();
    expect(
      (mocks.configCreate.mock.calls[0][0].data.travelContent as WrittenTravel)
        .transitInfo
    ).toBe("First");
  });

  it("organizer full-replace action keeps its unconditional upsert (unchanged behavior)", async () => {
    await adminUpdateEventTravelContent(EVENT_ID, {
      hotels: [{ name: "Marriott City Center" }],
      transitInfo: "Replaced wholesale",
    });
    expect(mocks.configUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.configUpdateMany).not.toHaveBeenCalled();
    expect(
      (mocks.configUpsert.mock.calls[0][0].update.travelContent as WrittenTravel)
        .transitInfo
    ).toBe("Replaced wholesale");
  });

  it.each([1992, 1993, 2000])('organizer upsert preserves the accepted boundary URL and trailing token (%s)', async length => {
    const bookingUrl = 'rooms.example/'.padEnd(1988, 'x') + 'TAIL' + 'z'.repeat(length - 1992);
    const accepted = normalizeTravelContentForSave({ hotels: [{ id: 'boundary', name: 'Hotel', bookingUrl }] })!;
    const result = await adminUpdateEventTravelContent(EVENT_ID, accepted), persisted = mocks.configUpsert.mock.calls[0][0].update.travelContent;
    expect(mocks.configUpsert).toHaveBeenCalledTimes(1); expect(persisted).toEqual(accepted);
    expect(persisted.hotels[0].bookingUrl).toBe('https://' + bookingUrl.slice(0, 1992));
    expect(persisted.hotels[0].bookingUrl.endsWith('TAIL')).toBe(true); expect(result).toEqual({ travelContent: persisted, updatedAt: T1 });
  });

  it("organizer save normalizes optional hotel fields without discarding other hotels or transit", async () => {
    const result = await adminUpdateEventTravelContent(EVENT_ID, {
      hotels: [{ id: "bare", name: "  Bare Domain Hotel  ", bookingUrl: "rooms.example/book", bookingDeadline: "2026-02-30" },
        { id: "blank", name: "Blank Link Hotel", bookingUrl: "   ", bookingDeadline: "2027-01-20" }],
      transitInfo: "  Take the airport train.  ",
    });
    expect(mocks.configUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.configUpdateMany).not.toHaveBeenCalled();
    const persisted = mocks.configUpsert.mock.calls[0][0].update.travelContent;
    expect(persisted).toEqual({
      hotels: [{ id: "bare", name: "Bare Domain Hotel", rate: null, bookingDeadline: null, bookingUrl: "https://rooms.example/book", address: null, notes: null },
        { id: "blank", name: "Blank Link Hotel", rate: null, bookingDeadline: "2027-01-20", bookingUrl: null, address: null, notes: null }],
      transitInfo: "Take the airport train.",
    });
    expect(result).toEqual({ travelContent: persisted, updatedAt: T1 }); expect(travelResult(result)).toEqual({ ok: true, data: null }); expect(mocks.revalidatePath).toHaveBeenCalledTimes(2);
  });

  it("rejects when neither field is provided, without writing", async () => {
    await expect(
      updateEventTravelContentTool({ eventId: EVENT_ID }, ctx, EVENT_ID)
    ).rejects.toThrow("No updatable travel fields provided");
    expectNoWrite();
  });

  it("rejects a non-array hotels value", async () => {
    await expect(
      updateEventTravelContentTool({ hotels: "Marriott" }, ctx, EVENT_ID)
    ).rejects.toThrow("hotels must be an array of hotel blocks");
    expectNoWrite();
  });
});
