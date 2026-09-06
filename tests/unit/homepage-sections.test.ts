/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { HomepageSection } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    homepageSection: { findMany: mocks.findMany },
  },
}));

vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ warn: mocks.warn }),
}));

import {
  DEFAULT_SECTION_ORDER,
  loadHomepageSections,
} from "@/lib/homepage-sections";

type Expect<T extends true> = T;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2)
    ? true
    : false;

// `npm run typecheck:ci` fails if Prisma ever exposes the legacy enum-backed
// column as the application's `type` field again.
type HomepageSectionTypeRemainsString = Expect<
  Equal<HomepageSection["type"], string>
>;
const homepageSectionTypeRemainsString: HomepageSectionTypeRemainsString = true;

describe("loadHomepageSections", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps an app-known value outside the frozen database enum readable", async () => {
    mocks.findMany.mockResolvedValue([
      {
        key: "news",
        type: "NEWS",
        orderIndex: 0,
        isVisible: true,
        config: null,
      },
    ]);

    await expect(loadHomepageSections("org-1")).resolves.toEqual([
      expect.objectContaining({ key: "news", type: "NEWS", isDefault: false }),
    ]);
    expect(homepageSectionTypeRemainsString).toBe(true);
  });

  it("skips an unknown string instead of throwing or restoring defaults", async () => {
    mocks.findMany.mockResolvedValue([
      {
        key: "future",
        type: "NOT_AN_ENUM_VALUE",
        orderIndex: 0,
        isVisible: true,
        config: null,
      },
    ]);

    await expect(loadHomepageSections("org-1")).resolves.toEqual([]);
    expect(mocks.warn).toHaveBeenCalledWith(
      "skipped unrecognised homepage section types",
      { organizationId: "org-1", unrecognised: 1 },
    );
  });

  it("uses defaults only when the registry has no rows", async () => {
    mocks.findMany.mockResolvedValue([]);

    const sections = await loadHomepageSections("org-1");

    expect(sections.map((section) => section.type)).toEqual(DEFAULT_SECTION_ORDER);
    expect(sections.every((section) => section.isDefault)).toBe(true);
  });
});
