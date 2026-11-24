/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#363 — getMediaPartnerTiersForApply is the server-action
 * form of the public apply page's published MEDIA tier list. It may read
 * sponsor tiers and benefit lines. It must not write, and it must not read or
 * return a per-person model or field.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { model: string; method: string; args: unknown };

const calls: Call[] = [];
const fns = new Map<string, ReturnType<typeof vi.fn>>();

const FIXTURE = [
  {
    id: "tier-1",
    name: "Logo",
    description: "Shown on the apply page",
    emailMailings: 0,
    benefitItems: [
      {
        id: "benefit-1",
        name: "Logo placement",
        description: "Site logo",
        quantity: 1,
      },
    ],
  },
];

const TIER_FIELDS = [
  "benefitItems",
  "description",
  "emailMailings",
  "id",
  "name",
] as const;
const BENEFIT_FIELDS = ["description", "id", "name", "quantity"] as const;

const PER_PERSON_MODELS = new Set([
  "user",
  "registration",
  "attendee",
  "speaker",
  "volunteerProfile",
  "volunteerApplication",
  "volunteerSignup",
  "eulaAcceptance",
  "dataSubjectRequest",
  "sponsorBenefitStatus",
]);

const WRITE_METHODS = new Set([
  "create",
  "createMany",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
]);

function modelApi(model: string) {
  return new Proxy(
    {},
    {
      get(_target, method) {
        if (typeof method !== "string") return undefined;
        const key = `${model}.${method}`;
        let fn = fns.get(key);
        if (!fn) {
          fn = vi.fn(async (args?: unknown) => {
            calls.push({ model, method, args });
            if (model === "sponsorTier" && method === "findMany") return FIXTURE;
            return [];
          });
          fns.set(key, fn);
        }
        return fn;
      },
    },
  );
}

vi.mock("@/lib/db", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, model) {
        if (typeof model !== "string" || model === "then") return undefined;
        return modelApi(model);
      },
    },
  ),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { getMediaPartnerTiersForApply } from "../../src/app/(public)/events/[eventSlug]/media-partners/actions";

describe("getMediaPartnerTiersForApply public read (#363)", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
  });

  it("reads published MEDIA tiers, writes nothing, and returns only tier fields", async () => {
    const tiers = await getMediaPartnerTiersForApply("event-1");

    expect(calls.map((call) => `${call.model}.${call.method}`)).toEqual([
      "sponsorTier.findMany",
    ]);
    for (const call of calls) {
      expect(PER_PERSON_MODELS.has(call.model)).toBe(false);
      expect(WRITE_METHODS.has(call.method)).toBe(false);
    }
    expect(calls[0]?.args).toEqual({
      where: { eventId: "event-1", kind: "MEDIA", isPublished: true },
      orderBy: { displayOrder: "asc" },
      select: {
        id: true,
        name: true,
        description: true,
        emailMailings: true,
        benefitItems: {
          orderBy: { displayOrder: "asc" },
          select: {
            id: true,
            name: true,
            description: true,
            quantity: true,
          },
        },
      },
    });

    expect(tiers).toEqual(FIXTURE);
    for (const tier of tiers) {
      expect(Object.keys(tier).sort()).toEqual([...TIER_FIELDS]);
      for (const benefit of tier.benefitItems) {
        expect(Object.keys(benefit).sort()).toEqual([...BENEFIT_FIELDS]);
      }
    }
  });

  it("is marked public for the media partner apply page", () => {
    const source = readFileSync(
      join(
        process.cwd(),
        "src/app/(public)/events/[eventSlug]/media-partners/actions.ts",
      ),
      "utf8",
    );
    const marker = source
      .slice(0, source.indexOf("export async function getMediaPartnerTiersForApply"))
      .split("\n")
      .at(-2);
    expect(marker).toMatch(/^\/\/ server-action-guard: public — \S/);
    expect(marker).toContain("/events/[eventSlug]/media-partners/apply");
    expect(marker).toContain("published MEDIA tier fields");
  });
});
