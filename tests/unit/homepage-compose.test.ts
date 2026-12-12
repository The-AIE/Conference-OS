/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, Fragment, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  planHomepage,
  RENDERABLE_SECTION_TYPES,
  renderHomepage,
  shownSectionTypes,
} from "@/lib/homepage-compose";
import {
  DEFAULT_SECTION_ORDER,
  HOMEPAGE_SECTION_TYPES,
} from "@/lib/homepage-sections";
import type {
  HomepageSectionType,
  ResolvedSection,
} from "@/lib/homepage-sections";

function mk(type: HomepageSectionType, key?: string): ResolvedSection {
  return {
    key: key ?? `default:${type}`,
    type,
    orderIndex: 0,
    config: Object.create(null) as Record<string, unknown>,
    isDefault: true,
  };
}

const RENDERABLE = new Set<string>(RENDERABLE_SECTION_TYPES);

function asElement(node: ReactNode): ReactElement<{ children?: ReactNode }> {
  expect(isValidElement(node)).toBe(true);
  return node as ReactElement<{ children?: ReactNode }>;
}

describe("RENDERABLE_SECTION_TYPES", () => {
  it("cover every default section, keep registration order, and every member is a known homepage type", () => {
    expect(DEFAULT_SECTION_ORDER).toEqual([
      "HERO",
      "SPONSOR_MARQUEE",
      "SIZZLE_REEL",
      "SPEAKERS",
      "TRACKS",
      "PROGRAM_DAYS",
      "TESTIMONIALS",
      "EVENTS_DIRECTORY",
      "NEWS",
      "NEWSLETTER",
      "CONTACT",
      "SITE_DIRECTORY",
    ]);
    for (const type of DEFAULT_SECTION_ORDER) {
      expect(RENDERABLE_SECTION_TYPES).toContain(type);
    }
    expect([...RENDERABLE_SECTION_TYPES]).toEqual([
      "HERO",
      "EVENTS_DIRECTORY",
      "SIZZLE_REEL",
      "SPONSOR_MARQUEE",
      "SPEAKERS",
      "NEWS",
      "NEWSLETTER",
      "CONTACT",
      "SITE_DIRECTORY",
      "MANIFESTO",
      "TRACKS",
      "PROGRAM_DAYS",
      "AUDIENCE_BAND",
      "SESSION_LIBRARY",
      "PLACE",
      "TESTIMONIALS",
      "TICKETS",
      "COMMITMENT",
      "HOME_HERO",
      "TRACK_RECORD",
      "NEXT_UP",
    ]);
    for (const type of RENDERABLE_SECTION_TYPES) {
      expect(HOMEPAGE_SECTION_TYPES).toContain(type);
    }
  });

  it("includes PROGRAM_DAYS after the existing renderer registrations", () => {
    expect(RENDERABLE_SECTION_TYPES).toContain("PROGRAM_DAYS");
  });

  it("appends AUDIENCE_BAND after PROGRAM_DAYS", () => {
    const programmeIndex = RENDERABLE_SECTION_TYPES.indexOf("PROGRAM_DAYS");
    expect(
      RENDERABLE_SECTION_TYPES.slice(programmeIndex, programmeIndex + 2),
    ).toEqual(["PROGRAM_DAYS", "AUDIENCE_BAND"]);
  });

  it("appends SESSION_LIBRARY after AUDIENCE_BAND", () => {
    const audienceIndex = RENDERABLE_SECTION_TYPES.indexOf("AUDIENCE_BAND");
    expect(
      RENDERABLE_SECTION_TYPES.slice(audienceIndex, audienceIndex + 2),
    ).toEqual(["AUDIENCE_BAND", "SESSION_LIBRARY"]);
  });

  it("appends PLACE after SESSION_LIBRARY", () => {
    const sessionLibraryIndex = RENDERABLE_SECTION_TYPES.indexOf("SESSION_LIBRARY");
    expect(
      RENDERABLE_SECTION_TYPES.slice(sessionLibraryIndex, sessionLibraryIndex + 2),
    ).toEqual(["SESSION_LIBRARY", "PLACE"]);
  });

  it("appends TESTIMONIALS after PLACE", () => {
    const placeIndex = RENDERABLE_SECTION_TYPES.indexOf("PLACE");
    expect(
      RENDERABLE_SECTION_TYPES.slice(placeIndex, placeIndex + 2),
    ).toEqual(["PLACE", "TESTIMONIALS"]);
  });

  it("appends TICKETS after TESTIMONIALS", () => {
    const testimonialsIndex = RENDERABLE_SECTION_TYPES.indexOf("TESTIMONIALS");
    expect(
      RENDERABLE_SECTION_TYPES.slice(testimonialsIndex, testimonialsIndex + 2),
    ).toEqual(["TESTIMONIALS", "TICKETS"]);
  });

  it("appends COMMITMENT after TICKETS, then the home page types (#1983)", () => {
    const ticketsIndex = RENDERABLE_SECTION_TYPES.indexOf("TICKETS");
    expect(
      RENDERABLE_SECTION_TYPES.slice(ticketsIndex, ticketsIndex + 4),
    ).toEqual(["TICKETS", "COMMITMENT", "HOME_HERO", "TRACK_RECORD"]);
  });

  it("appends NEXT_UP after the home page types", () => {
    expect(RENDERABLE_SECTION_TYPES.slice(-2)).toEqual([
      "TRACK_RECORD",
      "NEXT_UP",
    ]);
  });
});

describe("planHomepage", () => {
  it("yields the default order from default sections, passing key and config by identity", () => {
    const sections = DEFAULT_SECTION_ORDER.map((type) => mk(type));
    const plan = planHomepage(sections, RENDERABLE);

    expect(plan.map((entry) => entry.type)).toEqual([...DEFAULT_SECTION_ORDER]);
    expect(plan).toHaveLength(sections.length);
    for (let i = 0; i < plan.length; i += 1) {
      expect(plan[i]?.key).toBe(sections[i]?.key);
      expect(plan[i]?.config).toBe(sections[i]?.config);
    }
  });

  it("preserves input order and does not sort", () => {
    const sections = [mk("NEWS"), mk("HERO")];
    const plan = planHomepage(sections, RENDERABLE);
    expect(plan.map((entry) => entry.type)).toEqual(["NEWS", "HERO"]);
  });

  it("drops unrenderable types and keeps the rest; empty and all-unrenderable yield []", () => {
    const mixed = [mk("HERO"), mk("PHOTO_COLLAGE"), mk("NEWS")];
    expect(planHomepage(mixed, RENDERABLE).map((entry) => entry.type)).toEqual([
      "HERO",
      "NEWS",
    ]);

    const adversarial = [mk("PHOTO_COLLAGE"), mk("SCROLL_SET_PIECE")];
    expect(planHomepage(adversarial, RENDERABLE)).toEqual([]);
    expect(planHomepage([], RENDERABLE)).toEqual([]);
  });

  it("does not dedupe: two HEROs with distinct keys both survive, in order", () => {
    const first = mk("HERO", "hero-a");
    const second = mk("HERO", "hero-b");
    const plan = planHomepage([first, second], RENDERABLE);

    expect(plan).toHaveLength(2);
    expect(plan[0]?.key).toBe("hero-a");
    expect(plan[1]?.key).toBe("hero-b");
    expect(plan[0]?.key).toBe(first.key);
    expect(plan[1]?.key).toBe(second.key);
  });

  it("does not mutate the input", () => {
    // Frozen on purpose (Codex review of #1846 lane A): with plain objects an
    // in-place `sort()` is a stable no-op, so a snapshot comparison alone could
    // not catch it. A frozen array makes sort/reverse/push throw in strict mode,
    // and frozen elements make field writes throw — any in-place mutation is RED.
    const sections = Object.freeze(
      [mk("NEWS"), mk("HERO"), mk("PHOTO_COLLAGE")].map((section) => Object.freeze(section)),
    );
    const snapshot = structuredClone(sections);
    expect(() => planHomepage(sections, RENDERABLE)).not.toThrow();
    expect(sections).toEqual(snapshot);
  });
});

describe("renderHomepage", () => {
  it("walks the plan, in order, and only the plan", () => {
    const news = mk("NEWS");
    const hero = mk("HERO");
    const plan = [
      { key: news.key, type: news.type, config: news.config },
      { key: hero.key, type: hero.type, config: hero.config },
    ];
    const calls: string[] = [];
    const renderers = {
      HERO: () => {
        calls.push("HERO");
        return "H";
      },
      NEWS: () => {
        calls.push("NEWS");
        return "N";
      },
    };

    const output = renderHomepage(plan, renderers, {});

    expect(calls).toEqual(["NEWS", "HERO"]);
    expect(output).toEqual([
      createElement(Fragment, { key: news.key }, "N"),
      createElement(Fragment, { key: hero.key }, "H"),
    ]);
  });

  it("skips a missing renderer silently: no throw, no log, no call", () => {
    const hero = mk("HERO");
    const collage = mk("PHOTO_COLLAGE");
    const news = mk("NEWS");
    const plan = [hero, collage, news].map((section) => ({
      key: section.key,
      type: section.type,
      config: section.config,
    }));
    const collageRenderer = vi.fn(() => "C");
    const renderers = {
      HERO: vi.fn(() => "H"),
      NEWS: vi.fn(() => "N"),
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    let output: ReactNode[] = [];
    expect(() => {
      output = renderHomepage(plan, renderers, {});
    }).not.toThrow();

    expect(output).toHaveLength(2);
    expect(output).toEqual([
      createElement(Fragment, { key: hero.key }, "H"),
      createElement(Fragment, { key: news.key }, "N"),
    ]);
    expect(renderers.HERO).toHaveBeenCalledTimes(1);
    expect(renderers.NEWS).toHaveBeenCalledTimes(1);
    expect(collageRenderer).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();

    warn.mockRestore();
    error.mockRestore();
  });

  it("keys each output as a Fragment with the resolver key", () => {
    const hero = mk("HERO", "org:hero");
    const news = mk("NEWS", "org:news");
    const plan = [
      { key: hero.key, type: hero.type, config: hero.config },
      { key: news.key, type: news.type, config: news.config },
    ];
    const output = renderHomepage(
      plan,
      { HERO: () => "H", NEWS: () => "N" },
      {}
    );

    expect(output).toHaveLength(2);
    for (let i = 0; i < plan.length; i += 1) {
      const element = asElement(output[i]);
      expect(element.type).toBe(Fragment);
      expect(element.key).toBe(plan[i]?.key);
    }
  });

  it("passes config to the renderer by identity, null prototype intact", () => {
    const config = Object.create(null) as Record<string, unknown>;
    config.kicker = "live";
    const hero: ResolvedSection = {
      ...mk("HERO"),
      config,
    };
    const plan = [{ key: hero.key, type: hero.type, config: hero.config }];
    const output = renderHomepage(
      plan,
      {
        HERO: (_ctx: unknown, next: Record<string, unknown>) =>
          next as unknown as ReactNode,
      },
      {}
    );

    const element = asElement(output[0]);
    expect(element.props.children).toBe(config);
    expect(Object.getPrototypeOf(element.props.children)).toBe(null);
  });

  it("returns [] for an empty plan and calls no renderer", () => {
    const hero = vi.fn(() => "H");
    const news = vi.fn(() => "N");
    const output = renderHomepage([], { HERO: hero, NEWS: news }, {});
    expect(output).toEqual([]);
    expect(hero).not.toHaveBeenCalled();
    expect(news).not.toHaveBeenCalled();
  });
});

describe("shownSectionTypes", () => {
  const accepts = { HOME_HERO: (config: unknown) => (config as { ok?: boolean })?.ok === true };

  it("counts a HOME_HERO only when its renderer accepts the config", () => {
    const plan = [
      { type: "HOME_HERO", config: { ok: false } },
      { type: "NEXT_UP", config: {} },
    ];
    expect([...shownSectionTypes(plan, accepts)]).toEqual(["NEXT_UP"]);
    expect(shownSectionTypes([{ type: "HOME_HERO", config: { ok: true } }], accepts).has("HOME_HERO")).toBe(true);
  });

  it("counts every other type as planned", () => {
    expect([...shownSectionTypes([{ type: "HERO", config: {} }, { type: "CONTACT", config: {} }])]).toEqual([
      "HERO",
      "CONTACT",
    ]);
  });
});
