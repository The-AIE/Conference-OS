/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1970: update_organization_homepage MCP tool. Proves PATCH semantics, that
 * text/URL validation is the organizer form's own code (parity cases), the
 * curated-speaker validator, featured-event checks, and that every rejection
 * happens before any write or audit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "@/lib/mcp-acl";
import {
  normalizeOrganizationInput,
  organizationParentSiteFieldError,
  organizationUrlFieldError,
  validateOrganizationInput,
} from "@/lib/organization-form";

type OrgRow = Record<string, unknown> & { id: string };

const { store, mocks } = vi.hoisted(() => {
  const store = {
    org: null as OrgRow | null,
    events: new Map<string, string>(),
  };
  return {
    store,
    mocks: {
      orgFindFirst: vi.fn(),
      orgUpdate: vi.fn(),
      eventFindUnique: vi.fn(),
      auditLogCreate: vi.fn(),
      revalidatePath: vi.fn(),
    },
  };
});

vi.mock("@/lib/db", () => {
  const client = {
    organization: { findFirst: mocks.orgFindFirst, update: mocks.orgUpdate },
    event: { findUnique: mocks.eventFindUnique },
    auditLog: { create: mocks.auditLogCreate },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(client),
  };
  return { prisma: client };
});
vi.mock("@/lib/prisma-retry", async () => {
  const { prisma } = await import("@/lib/db");
  return {
    withSerializableRetry: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(prisma),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import { updateOrganizationHomepageTool } from "../../src/lib/mcp-tools/handlers";

const ctx: McpAuthContext = {
  keyId: "key_cos_admin",
  eventId: null,
  scopes: ["mcp"],
  role: "cos_admin",
};

function slugFor(eventId: unknown): { slug: string } | null {
  return typeof eventId === "string" && store.events.has(eventId)
    ? { slug: store.events.get(eventId)! }
    : null;
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  store.events = new Map([
    ["event-2027", "all-things-ai-2027"],
    ["event-2026", "all-things-ai-2026"],
  ]);
  store.org = {
    id: "org-1",
    heroHeadline: "Old headline",
    heroSubhead: "Old subhead",
    sizzleVideoUrl: null,
    sizzlePosterUrl: null,
    heroBackgroundImageUrl: null,
    heroBackgroundVideoUrl: null,
    heroBackgroundPosterUrl: null,
    featuredEventId: "event-2027",
    featuredSpeakerNames: [],
  };
  mocks.orgFindFirst.mockImplementation(async () =>
    store.org
      ? { id: store.org.id, featuredEvent: slugFor(store.org.featuredEventId) }
      : null
  );
  mocks.eventFindUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) =>
      store.events.has(where.id) ? { id: where.id } : null
  );
  mocks.orgUpdate.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      store.org = { ...store.org!, ...data };
      return { ...store.org, featuredEvent: slugFor(store.org.featuredEventId) };
    }
  );
});

function writtenData(): Record<string, unknown> {
  expect(mocks.orgUpdate).toHaveBeenCalledTimes(1);
  return mocks.orgUpdate.mock.calls[0][0].data;
}

function expectNoWrite() {
  expect(mocks.orgUpdate).not.toHaveBeenCalled();
  expect(mocks.auditLogCreate).not.toHaveBeenCalled();
}

describe("update_organization_homepage (#1970)", () => {
  it("writes only the fields sent and curates speakers in order, trimmed and de-duplicated", async () => {
    const result = await updateOrganizationHomepageTool(
      {
        featuredSpeakerNames: [
          "John Willis",
          "  James Kaplan ",
          "whurley",
          "John Willis",
        ],
      },
      ctx,
      null
    );

    expect(writtenData()).toEqual({
      featuredSpeakerNames: ["John Willis", "James Kaplan", "whurley"],
    });
    expect(result.featuredSpeakerNames).toEqual([
      "John Willis",
      "James Kaplan",
      "whurley",
    ]);
    // Omitted fields keep their stored values.
    expect(result.heroHeadline).toBe("Old headline");
    expect(result.featuredEventSlug).toBe("all-things-ai-2027");
  });

  it("clears text and URL fields with null, and un-curates with null or []", async () => {
    await updateOrganizationHomepageTool(
      { heroSubhead: null, sizzleVideoUrl: null, featuredSpeakerNames: null },
      ctx,
      null
    );
    expect(writtenData()).toEqual({
      heroSubhead: null,
      sizzleVideoUrl: null,
      featuredSpeakerNames: [],
    });

    mocks.orgUpdate.mockClear();
    await updateOrganizationHomepageTool({ featuredSpeakerNames: [] }, ctx, null);
    expect(writtenData()).toEqual({ featuredSpeakerNames: [] });
  });

  it("normalizes text and URL fields with the organizer form's own normalizer", async () => {
    const raw = {
      heroHeadline: "  The AI Conference for Business.  ",
      heroBackgroundImageUrl: "allthingsai.org",
      sizzlePosterUrl: "/brand/poster.jpg",
    };
    await updateOrganizationHomepageTool(raw, ctx, null);

    expect(writtenData()).toEqual(normalizeOrganizationInput(raw));
  });

  it("rejects a bad URL with the organizer form's exact message, before any write", async () => {
    const bad = "javascript:alert(1)";
    const message = organizationUrlFieldError(bad);
    expect(message).toBeTruthy();

    await expect(
      updateOrganizationHomepageTool({ heroBackgroundVideoUrl: bad }, ctx, null)
    ).rejects.toThrow(`heroBackgroundVideoUrl: ${message}`);
    expectNoWrite();
  });

  it("rejects an oversized blank URL exactly like the form, without clearing the stored value", async () => {
    const blank = " ".repeat(2049);
    const message = organizationUrlFieldError(blank);
    expect(message).toBeTruthy();

    await expect(
      updateOrganizationHomepageTool({ heroBackgroundImageUrl: blank }, ctx, null)
    ).rejects.toThrow(`heroBackgroundImageUrl: ${message}`);
    expectNoWrite();

    // An ordinary empty string still clears, exactly as the form treats it.
    expect(organizationUrlFieldError("")).toBeFalsy();
    await updateOrganizationHomepageTool({ sizzlePosterUrl: "" }, ctx, null);
    expect(writtenData()).toEqual({ sizzlePosterUrl: null });
  });

  it.each([
    ["a non-array", "John Willis", "must be an array"],
    ["a non-string entry", ["John Willis", 7], "featuredSpeakerNames[1] must be a string"],
    ["a blank entry", ["   "], "featuredSpeakerNames[0] is empty"],
    ["an over-long entry", ["x".repeat(121)], "longer than 120 characters"],
    ["an invisible character", ["John\u200bWillis"], "control or invisible characters"],
    ["too many names", Array.from({ length: 51 }, (_, i) => `Speaker ${i}`), "at most 50 names"],
  ])("rejects a speaker list with %s, before any write", async (_label, value, message) => {
    await expect(
      updateOrganizationHomepageTool({ featuredSpeakerNames: value }, ctx, null)
    ).rejects.toThrow(message);
    expectNoWrite();
  });

  it("requires the featured event to exist, and un-features on an empty id", async () => {
    await expect(
      updateOrganizationHomepageTool({ featuredEventId: "missing" }, ctx, null)
    ).rejects.toThrow("Featured event not found.");
    expectNoWrite();

    await updateOrganizationHomepageTool({ featuredEventId: "  " }, ctx, null);
    expect(writtenData()).toEqual({ featuredEventId: null });
  });

  it("revalidates the root, the organizer form, and both the new and previous featured event pages", async () => {
    await updateOrganizationHomepageTool({ featuredEventId: "event-2026" }, ctx, null);

    const paths = mocks.revalidatePath.mock.calls.map((call) => call[0]);
    expect(paths).toEqual(
      expect.arrayContaining([
        "/",
        "/organizer/organization",
        "/events/all-things-ai-2026",
        "/events/all-things-ai-2027",
      ])
    );
  });

  it("audits the call with the fields sent", async () => {
    await updateOrganizationHomepageTool(
      { heroHeadline: "New", featuredSpeakerNames: ["John Willis"] },
      ctx,
      null
    );

    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
    const { data } = mocks.auditLogCreate.mock.calls[0][0];
    expect(data).toMatchObject({
      action: "MCP_UPDATE_ORGANIZATION_HOMEPAGE",
      entityType: "organization",
      entityId: "org-1",
      diff: expect.objectContaining({
        fields: ["heroHeadline", "featuredSpeakerNames"],
      }),
    });
  });

  it("refuses an empty patch and ignores keys it does not own", async () => {
    await expect(updateOrganizationHomepageTool({}, ctx, null)).rejects.toThrow(
      "No updatable organization homepage fields provided"
    );
    await expect(
      updateOrganizationHomepageTool(
        { eventId: "event-2027", name: "Renamed", tagline: "x" },
        ctx,
        null
      )
    ).rejects.toThrow("No updatable organization homepage fields provided");
    expectNoWrite();
  });

  it("never creates an Organization row", async () => {
    store.org = null;
    await expect(
      updateOrganizationHomepageTool({ heroHeadline: "New" }, ctx, null)
    ).rejects.toThrow("No organization exists yet");
    expectNoWrite();
  });

  it("maps a featured-event uniqueness race to a clean error", async () => {
    mocks.orgUpdate.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" })
    );
    await expect(
      updateOrganizationHomepageTool({ featuredEventId: "event-2026" }, ctx, null)
    ).rejects.toThrow("already featured by another organization");
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });
});

describe("update_organization_homepage parent site (#1983)", () => {
  it("sets the parent site, trimming and promoting a bare domain to https like the form", async () => {
    const result = await updateOrganizationHomepageTool(
      { parentSiteUrl: " brand.example.org ", parentSiteName: "  Brand  " },
      ctx,
      null
    );
    expect(writtenData()).toEqual({
      parentSiteUrl: "https://brand.example.org",
      parentSiteName: "Brand",
    });
    expect(result).toMatchObject({
      parentSiteUrl: "https://brand.example.org",
      parentSiteName: "Brand",
    });
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
  });

  it("clears both with null", async () => {
    store.org = { ...store.org!, parentSiteUrl: "https://brand.example.org", parentSiteName: "Brand" };
    const result = await updateOrganizationHomepageTool(
      { parentSiteUrl: null, parentSiteName: null },
      ctx,
      null
    );
    expect(writtenData()).toEqual({ parentSiteUrl: null, parentSiteName: null });
    expect(result).toMatchObject({ parentSiteUrl: null, parentSiteName: null });
  });

  it.each([
    "http://brand.example.org",
    "/about",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
  ])("rejects %s with the organizer form's exact message, before any write", async (bad) => {
    const message = organizationParentSiteFieldError("parentSiteUrl", bad);
    expect(message).toBeTruthy();
    expect(validateOrganizationInput({ name: "Site", parentSiteUrl: bad }).parentSiteUrl).toBe(message);
    await expect(
      updateOrganizationHomepageTool({ parentSiteUrl: bad }, ctx, null)
    ).rejects.toThrow(`parentSiteUrl: ${message}`);
    expectNoWrite();
  });

  it("caps the parent site name like the form", async () => {
    const long = "x".repeat(81);
    const message = organizationParentSiteFieldError("parentSiteName", long);
    expect(message).toBe("Parent site name must be 80 characters or fewer.");
    expect(validateOrganizationInput({ name: "Site", parentSiteName: long }).parentSiteName).toBe(message);
    await expect(
      updateOrganizationHomepageTool({ parentSiteName: long }, ctx, null)
    ).rejects.toThrow(`parentSiteName: ${message}`);
    expectNoWrite();
  });
});
