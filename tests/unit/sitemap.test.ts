/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  eventFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findMany: mocks.eventFindMany },
  },
}));

import sitemap from "@/app/sitemap";

describe("sitemap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    delete process.env.VERCEL_URL;
  });

  it("includes published event routes when the database is available", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://conference-os-vercel.vercel.app";
    const updatedAt = new Date("2026-07-18T12:00:00.000Z");
    mocks.eventFindMany.mockResolvedValue([
      {
        slug: "all-things-ai-2027",
        updatedAt,
        cfpOpen: true,
        scholarshipOpen: false,
        ticketSaleOpen: true,
      },
    ]);

    const routes = await sitemap();

    expect(routes.map((route) => route.url)).toEqual([
      "https://conference-os-vercel.vercel.app",
      "https://conference-os-vercel.vercel.app/events",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/schedule",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/speakers",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/register",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/cfp",
    ]);
    expect(routes.every((r) => !r.url.includes("conference-os.com"))).toBe(
      true
    );
  });

  it("keeps static routes when the event query cannot reach the database", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://conference-os-vercel.vercel.app";
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.eventFindMany.mockRejectedValue({ code: "P1001" });

    const routes = await sitemap();

    expect(routes.map((route) => route.url)).toEqual([
      "https://conference-os-vercel.vercel.app",
      "https://conference-os-vercel.vercel.app/events",
    ]);
    expect(errorSpy).toHaveBeenCalledWith(
      "[sitemap] Database query failed; returning static routes only."
    );

    errorSpy.mockRestore();
  });
});
