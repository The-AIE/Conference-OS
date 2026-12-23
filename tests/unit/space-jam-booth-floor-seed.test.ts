/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1798 Phase C2 — AI Space Jam expo-floor BoothSpace seed. Assert against
 * seed source (readFileSync) so we never need a live database.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SEED = join(ROOT, "scripts", "seed-ai-space-jam.ts");
const src = readFileSync(SEED, "utf8");

function sliceConst(name: string): string {
  const start = src.indexOf(name);
  expect(start, `missing ${name}`).toBeGreaterThan(-1);
  const end = src.indexOf("];", start);
  expect(end, `unclosed ${name}`).toBeGreaterThan(start);
  return src.slice(start, end + 2);
}

type FloorEntry = {
  boothNumber: string;
  sizeLabel: string;
  status: string;
  sponsorCompanyName: string | null;
  heldUntilDays: number | null;
  geometry: { x: number; y: number; w: number; h: number } | null;
};

function parseFloorEntries(block: string): FloorEntry[] {
  const entries: FloorEntry[] = [];
  const numRe = /boothNumber:\s*"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = numRe.exec(block)) !== null) {
    const boothNumber = match[1]!;
    const objStart = block.lastIndexOf("{", match.index);
    if (objStart < 0) continue;
    let depth = 0;
    let objEnd = -1;
    for (let i = objStart; i < block.length; i++) {
      const ch = block[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          objEnd = i;
          break;
        }
      }
    }
    if (objEnd < 0) continue;
    const obj = block.slice(objStart, objEnd + 1);
    const geom = obj.match(
      /geometry:\s*\{\s*x:\s*([\d.]+),\s*y:\s*([\d.]+),\s*w:\s*([\d.]+),\s*h:\s*([\d.]+)\s*\}/
    );
    entries.push({
      boothNumber,
      sizeLabel: obj.match(/sizeLabel:\s*"([^"]+)"/)?.[1] ?? "",
      status: obj.match(/status:\s*"(AVAILABLE|HELD|ASSIGNED)"/)?.[1] ?? "",
      sponsorCompanyName:
        obj.match(/sponsorCompanyName:\s*"([^"]+)"/)?.[1] ?? null,
      heldUntilDays: obj.match(/heldUntilDays:\s*(\d+)/)?.[1]
        ? Number(obj.match(/heldUntilDays:\s*(\d+)/)?.[1])
        : null,
      geometry: geom
        ? {
            x: Number(geom[1]),
            y: Number(geom[2]),
            w: Number(geom[3]),
            h: Number(geom[4]),
          }
        : null,
    });
  }
  return entries;
}

describe("AI Space Jam booth floor seed (#1798)", () => {
  const floorBlock = sliceConst("const BOOTH_FLOOR_SPACES: BoothFloorSeed[]");
  const sponsorsBlock = sliceConst("const SPONSORS: SponsorSeed[]");
  const floor = parseFloorEntries(floorBlock);

  it("seeds 15–20 BoothSpace rows with a size mix and a stage-adjacent premium row", () => {
    expect(floor.length).toBeGreaterThanOrEqual(15);
    expect(floor.length).toBeLessThanOrEqual(20);
    const sizes = new Set(floor.map((b) => b.sizeLabel));
    expect(sizes.size).toBeGreaterThanOrEqual(2);
    expect(sizes.has("10x10")).toBe(true);
    expect([...sizes].some((s) => s !== "10x10")).toBe(true);

    const assignedPremium = floor.filter(
      (b) =>
        b.status === "ASSIGNED" &&
        b.geometry != null &&
        b.geometry.y <= 12 &&
        (b.sizeLabel === "20x10" || b.sizeLabel === "10x12")
    );
    expect(assignedPremium.length).toBeGreaterThanOrEqual(2);
  });

  it("covers AVAILABLE, HELD, and ASSIGNED, with most inventory still for sale", () => {
    const byStatus = {
      AVAILABLE: floor.filter((b) => b.status === "AVAILABLE"),
      HELD: floor.filter((b) => b.status === "HELD"),
      ASSIGNED: floor.filter((b) => b.status === "ASSIGNED"),
    };
    expect(byStatus.AVAILABLE.length).toBeGreaterThan(0);
    expect(byStatus.HELD.length).toBeGreaterThanOrEqual(1);
    expect(byStatus.HELD.length).toBeLessThanOrEqual(2);
    expect(byStatus.ASSIGNED.length).toBeGreaterThanOrEqual(4);
    expect(byStatus.ASSIGNED.length).toBeLessThanOrEqual(6);
    expect(byStatus.AVAILABLE.length).toBeGreaterThan(byStatus.ASSIGNED.length);
  });

  it("links ASSIGNED (and HELD) booths to real seeded EventSponsor company names and matching booth numbers", () => {
    const assigned = floor.filter((b) => b.status === "ASSIGNED");
    expect(assigned.length).toBeGreaterThan(0);
    for (const b of assigned) {
      expect(b.sponsorCompanyName, `${b.boothNumber} missing sponsor`).toBeTruthy();
      expect(sponsorsBlock).toContain(`companyName: "${b.sponsorCompanyName}"`);
      expect(sponsorsBlock).toContain(`boothNumber: "${b.boothNumber}"`);
    }
    const held = floor.filter((b) => b.status === "HELD");
    for (const b of held) {
      expect(b.sponsorCompanyName, `${b.boothNumber} HELD missing sponsor`).toBeTruthy();
      expect(sponsorsBlock).toContain(`companyName: "${b.sponsorCompanyName}"`);
      expect(sponsorsBlock).toContain(`boothNumber: "${b.boothNumber}"`);
      expect(b.heldUntilDays).toBeGreaterThanOrEqual(2);
      expect(b.heldUntilDays).toBeLessThanOrEqual(14);
    }
    const available = floor.filter((b) => b.status === "AVAILABLE");
    for (const b of available) {
      expect(b.sponsorCompanyName).toBeNull();
    }
  });

  it("stores percentage geometry on every booth and never fabricates a mapUrl", () => {
    for (const b of floor) {
      expect(b.geometry, `${b.boothNumber} missing geometry`).not.toBeNull();
      const g = b.geometry!;
      for (const n of [g.x, g.y, g.w, g.h]) {
        expect(Number.isFinite(n)).toBe(true);
        expect(n).toBeGreaterThan(0);
        expect(n).toBeLessThanOrEqual(100);
      }
      expect(g.x + g.w).toBeLessThanOrEqual(100);
      expect(g.y + g.h).toBeLessThanOrEqual(100);
    }
    expect(src).toMatch(/mapUrl:\s*null/);
    expect(floorBlock).not.toMatch(/mapUrl:\s*"/);
    expect(floorBlock).not.toContain("/venues/");
    expect(floorBlock).not.toMatch(/https?:\/\//);
  });

  it("wipes BoothSpace event-scoped before EventSponsor delete and again before recreate", () => {
    expect(src).toContain("prisma.boothSpace.deleteMany");
    const wipeIdx = src.indexOf("const delBooths = await prisma.boothSpace.deleteMany");
    const sponsorDelIdx = src.indexOf("prisma.eventSponsor.deleteMany");
    expect(wipeIdx).toBeGreaterThan(0);
    expect(sponsorDelIdx).toBeGreaterThan(wipeIdx);
    expect(src).toContain("INSERT — expo floor BoothSpace inventory (#1798)");
    expect(src).toContain("eventSponsorByCompany");
    expect(src).toContain("no dangling ids");
  });
});

// The fictional venue must also be used for lookup, so a previous real venue
// cannot be reused just because its record exists in the target database.
it("resolves the fictional hall consistently for lookup and creation", () => {
  const source = readFileSync(SEED, "utf8");
  const helper = source.slice(source.indexOf("async function resolveVenue("), source.indexOf("async function resolveOffsiteVenue("));
  expect(helper).toContain(`where: { name: "Mission Assembly Hall", wifiNetwork: "AI-Space-Jam-Demo",
      events: { some: { slug: EVENT_SLUG, seedBatch: { startsWith: "seed-ai-space-jam:" } }, every: { slug: EVENT_SLUG } }, boothLayouts: { none: {} },
      rooms: { every: {
        sessions: { every: { event: { slug: EVENT_SLUG } } },
        tracks: { every: { event: { slug: EVENT_SLUG } } },
      } },
    }`);
  expect(helper).toContain('name: "Mission Assembly Hall",');
});
