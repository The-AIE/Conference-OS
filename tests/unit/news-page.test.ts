/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  postFindMany: vi.fn(),
  postFindFirst: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    post: {
      findMany: mocks.postFindMany,
      findFirst: mocks.postFindFirst,
    },
  },
}));

vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));

import NewsIndexPage from "../../src/app/(public)/news/page";
import NewsPostPage from "../../src/app/(public)/news/[slug]/page";

const publishedAt = new Date("2026-07-24T15:00:00.000Z");

const publicCard = {
  id: "post_1",
  slug: "launch-notes",
  title: "Launch notes",
  excerpt: "What changed on the flight deck.",
  category: "Announcement",
  authorName: "ConferenceOS",
  coverImageUrl: "https://example.com/launch.jpg",
  publishedAt,
};

const publicPost = {
  ...publicCard,
  body: [
    "<p>Safe <strong>dispatch</strong>.</p>",
    '<script>window.__newsSecret = "leaked"</script>',
    '<img src="x" onerror="window.__newsSecret = \'handler\'">',
  ].join(""),
};

function expectPublishedFilter(where: unknown, slug?: string) {
  expect(where).toEqual({
    ...(slug ? { slug } : {}),
    status: "PUBLISHED",
    publishedAt: { not: null },
  });
}

describe("public news pages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.postFindMany.mockResolvedValue([]);
    mocks.postFindFirst.mockResolvedValue(null);
  });

  it("queries only published posts in newest-first order with a card-safe projection", async () => {
    // Include a body field in the mock result so the render assertion catches
    // accidental card leakage even though Prisma honors the selected fields in
    // production.
    mocks.postFindMany.mockResolvedValue([
      { ...publicCard, body: "PRIVATE BODY MUST NOT APPEAR" },
    ]);

    const markup = renderToStaticMarkup(await NewsIndexPage());
    const query = mocks.postFindMany.mock.calls[0]?.[0] as {
      where: unknown;
      orderBy: unknown;
      select?: Record<string, boolean>;
    };

    expectPublishedFilter(query.where);
    expect(query.orderBy).toEqual({ publishedAt: "desc" });
    expect(query.select).toBeDefined();
    expect(query.select).toMatchObject({
      id: true,
      slug: true,
      title: true,
      excerpt: true,
      category: true,
      authorName: true,
      publishedAt: true,
    });
    expect(query.select).not.toHaveProperty("body");
    expect(Object.values(query.select ?? {})).not.toContain(false);

    expect(markup).toContain('href="/news/launch-notes"');
    expect(markup).toContain("Launch notes");
    expect(markup).toContain("What changed on the flight deck.");
    expect(markup).toContain("Announcement");
    expect(markup).toContain("ConferenceOS");
    expect(markup).not.toContain("PRIVATE BODY MUST NOT APPEAR");
  });

  it("returns body-bearing public markup when no posts have been published", async () => {
    mocks.postFindMany.mockResolvedValue([]);

    const markup = renderToStaticMarkup(await NewsIndexPage());

    expect(markup.length).toBeGreaterThan(80);
    expect(markup).toMatch(/news/i);
    expect(markup).toMatch(/no .{0,30}(posts|news)|check back/i);
  });

  it("returns a body-bearing fallback without leaking database errors", async () => {
    const error = new Error(
      "P1001 DATABASE_URL=postgres://private-user:private-pass@private-host/db",
    );
    mocks.postFindMany.mockRejectedValue(error);

    const markup = renderToStaticMarkup(await NewsIndexPage());

    expect(markup.length).toBeGreaterThan(80);
    expect(markup).toMatch(/news/i);
    expect(markup).not.toContain("DATABASE_URL");
    expect(markup).not.toContain("private-pass");
  });

  it("loads a published detail through a publication-gated projection and sanitizes stored HTML again", async () => {
    mocks.postFindFirst.mockResolvedValue(publicPost);

    const markup = renderToStaticMarkup(
      await NewsPostPage({
        params: Promise.resolve({ slug: "launch-notes" }),
      }),
    );
    const query = mocks.postFindFirst.mock.calls[0]?.[0] as {
      where: unknown;
      select?: Record<string, boolean>;
    };

    expectPublishedFilter(query.where, "launch-notes");
    expect(query.select).toBeDefined();
    expect(query.select).toMatchObject({
      title: true,
      excerpt: true,
      body: true,
      category: true,
      authorName: true,
      publishedAt: true,
    });
    expect(Object.values(query.select ?? {})).not.toContain(false);

    expect(markup).toContain("Launch notes");
    expect(markup).toContain("<strong>dispatch</strong>");
    expect(markup).toContain("ConferenceOS");
    expect(markup).not.toMatch(/<script/i);
    expect(markup).not.toContain("window.__newsSecret");
    expect(markup).not.toMatch(/\sonerror=/i);
  });

  it.each(["missing-post", "draft-post"])(
    "returns not-found for a missing or unpublished detail (%s)",
    async (slug) => {
      mocks.postFindFirst.mockResolvedValue(null);

      await expect(
        NewsPostPage({ params: Promise.resolve({ slug }) }),
      ).rejects.toThrow("NEXT_NOT_FOUND");

      const query = mocks.postFindFirst.mock.calls[0]?.[0] as {
        where: unknown;
      };
      expectPublishedFilter(query.where, slug);
      expect(mocks.notFound).toHaveBeenCalledOnce();
    },
  );
});
