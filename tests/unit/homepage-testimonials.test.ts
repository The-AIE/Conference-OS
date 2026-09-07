/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeRenderContext } from "@/components/homepage-renderers";

const mocks = vi.hoisted(() => ({
  eventTestimonialFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    eventTestimonial: { findMany: mocks.eventTestimonialFindMany },
  },
}));

import { TestimonialVideo } from "@/components/homepage/testimonial-video";
import { renderTestimonials } from "@/components/homepage/testimonials";
import type { HomepageTestimonial } from "@/lib/homepage-testimonial-packet";
import { loadTestimonialsData } from "@/lib/homepage-testimonials";
import {
  loadHomepageSectionData,
  SECTION_DATA_LOADERS,
  type SectionData,
  type SectionDataLoaderArgs,
} from "@/lib/homepage-section-data";

const CONSENTED_AT = new Date("2026-09-01T00:00:00.000Z");
const LOADER_ARGS: SectionDataLoaderArgs = {
  orgId: "site-org",
  featuredEventId: "not-used",
};

function databaseRow(
  id: string,
  overrides: Partial<{
    authorName: string;
    quote: string;
    status: string;
    consentedAt: Date | null;
    mediaUrl: string | null;
    mediaType: string | null;
    captionsUrl: string | null;
    mediaPosterUrl: string | null;
  }> = {},
) {
  return {
    id,
    authorName: overrides.authorName ?? `Person ${id}`,
    quote: overrides.quote ?? `Quote ${id}`,
    status: overrides.status ?? "APPROVED",
    consentedAt:
      overrides.consentedAt === undefined
        ? CONSENTED_AT
        : overrides.consentedAt,
    mediaUrl:
      overrides.mediaUrl === undefined
        ? `https://site-org.ufs.sh/f/${id}-video`
        : overrides.mediaUrl,
    mediaType: overrides.mediaType ?? "video/mp4",
    captionsUrl:
      overrides.captionsUrl === undefined
        ? `https://site-org.ufs.sh/f/${id}-captions`
        : overrides.captionsUrl,
    mediaPosterUrl:
      overrides.mediaPosterUrl === undefined
        ? `https://site-org.ufs.sh/f/${id}-poster`
        : overrides.mediaPosterUrl,
  };
}

function testimonial(
  id: string,
  overrides: Partial<HomepageTestimonial> = {},
): HomepageTestimonial {
  return {
    id,
    authorName: `Person ${id}`,
    quote: `Quote ${id}`,
    video: {
      src: `https://site-org.ufs.sh/f/${id}-video`,
      contentType: "video/mp4",
      captionsSrc: `https://site-org.ufs.sh/f/${id}-captions`,
      posterSrc: `https://site-org.ufs.sh/f/${id}-poster`,
    },
    ...overrides,
  };
}

function rendererContext(
  sectionData: Readonly<SectionData>,
): HomeRenderContext {
  return { sectionData } as HomeRenderContext;
}

function installMotionPreference(initiallyReduced = false) {
  let reduced = initiallyReduced;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const query = {
    get matches() {
      return reduced;
    },
    media: "(prefers-reduced-motion: reduce)",
    onchange: null,
    addEventListener: vi.fn(
      (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
    ),
    removeEventListener: vi.fn(
      (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
    ),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } as unknown as MediaQueryList;

  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => query),
  );

  return {
    listenerCount: () => listeners.size,
    set(reduce: boolean) {
      reduced = reduce;
      const event = {
        matches: reduce,
        media: query.media,
      } as MediaQueryListEvent;
      for (const listener of [...listeners]) listener(event);
    },
  };
}

describe("TESTIMONIALS consent-gated loader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventTestimonialFindMany.mockResolvedValue([]);
  });

  it("queries the singleton site scope with consent and approval gates, deterministic order, and a minimal select", async () => {
    mocks.eventTestimonialFindMany.mockResolvedValue([databaseRow("approved")]);

    await expect(loadTestimonialsData(LOADER_ARGS)).resolves.toEqual({
      testimonials: [
        {
          id: "approved",
          authorName: "Person approved",
          quote: "Quote approved",
          video: {
            src: "https://site-org.ufs.sh/f/approved-video",
            contentType: "video/mp4",
            captionsSrc: "https://site-org.ufs.sh/f/approved-captions",
            posterSrc: "https://site-org.ufs.sh/f/approved-poster",
          },
        },
      ],
    });
    expect(mocks.eventTestimonialFindMany).toHaveBeenCalledWith({
      where: {
        status: "APPROVED",
        consentedAt: { not: null },
      },
      orderBy: [{ orderIndex: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        authorName: true,
        quote: true,
        status: true,
        consentedAt: true,
        mediaUrl: true,
        mediaType: true,
        captionsUrl: true,
        mediaPosterUrl: true,
      },
    });
  });

  it("applies a redundant hostile-row consent and status filter before creating the renderer packet", async () => {
    const hostile = new Proxy(databaseRow("hostile"), {
      get(target, property, receiver) {
        if (property === "quote") throw new Error("private hostile row detail");
        return Reflect.get(target, property, receiver);
      },
    });
    mocks.eventTestimonialFindMany.mockResolvedValue([
      databaseRow("no-consent", {
        consentedAt: null,
        quote: "MUST NEVER RENDER NO CONSENT",
      }),
      databaseRow("pending", {
        status: "PENDING",
        quote: "MUST NEVER RENDER PENDING",
      }),
      hostile,
      databaseRow("safe", { mediaUrl: null }),
    ]);

    const packet = await loadTestimonialsData(LOADER_ARGS);

    expect(packet).toEqual({
      testimonials: [
        {
          id: "safe",
          authorName: "Person safe",
          quote: "Quote safe",
          video: null,
        },
      ],
    });
    const html = renderToStaticMarkup(
      renderTestimonials(rendererContext(packet), {}),
    );
    expect(html).toContain("Quote safe");
    expect(html).not.toContain("MUST NEVER RENDER NO CONSENT");
    expect(html).not.toContain("MUST NEVER RENDER PENDING");
    expect(html).not.toContain("private hostile row detail");
  });

  it("keeps only exact supported video types and safe UploadThing asset URLs in the public packet", async () => {
    mocks.eventTestimonialFindMany.mockResolvedValue([
      databaseRow("valid", {
        mediaType: "video/quicktime",
        mediaPosterUrl: null,
      }),
      databaseRow("wide-type", { mediaType: "video/ogg" }),
      databaseRow("unsafe-source", {
        mediaUrl: "https://evil.example/video.mp4",
      }),
      databaseRow("missing-captions", { captionsUrl: null }),
      databaseRow("unsafe-poster", {
        mediaPosterUrl: "https://site-org.ufs.sh.evil.example/poster.jpg",
      }),
    ]);

    const packet = await loadTestimonialsData(LOADER_ARGS);

    expect(packet.testimonials).toHaveLength(5);
    expect(packet.testimonials?.map(({ video }) => video)).toEqual([
      {
        src: "https://site-org.ufs.sh/f/valid-video",
        contentType: "video/quicktime",
        captionsSrc: "https://site-org.ufs.sh/f/valid-captions",
        posterSrc: null,
      },
      null,
      null,
      null,
      null,
    ]);
  });

  it("returns an explicit empty packet without a site organization or when the successful query has zero rows", async () => {
    await expect(
      loadTestimonialsData({ orgId: null, featuredEventId: null }),
    ).resolves.toEqual({ testimonials: [] });
    expect(mocks.eventTestimonialFindMany).not.toHaveBeenCalled();

    await expect(loadTestimonialsData(LOADER_ARGS)).resolves.toEqual({
      testimonials: [],
    });
    expect(mocks.eventTestimonialFindMany).toHaveBeenCalledTimes(1);
  });

  it("is registered and invoked once through the plan-aware composer", async () => {
    const sectionData = await loadHomepageSectionData(
      [{ type: "TESTIMONIALS" }, { type: "TESTIMONIALS" }],
      LOADER_ARGS,
    );

    expect(SECTION_DATA_LOADERS.TESTIMONIALS).toBe(loadTestimonialsData);
    expect(mocks.eventTestimonialFindMany).toHaveBeenCalledTimes(1);
    expect(sectionData).toEqual({ testimonials: [] });
  });

  it.each(["P2021", "P2022"])(
    "degrades missing testimonial storage %s to a sanitized empty slice",
    async (code) => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      mocks.eventTestimonialFindMany.mockRejectedValue(
        Object.assign(new Error("private database detail"), { code }),
      );

      await expect(loadTestimonialsData(LOADER_ARGS)).resolves.toEqual({});

      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0]);
      expect(line).toContain(code);
      expect(line).not.toContain("private database detail");
      warn.mockRestore();
    },
  );

  it("rethrows unexpected failures for sanitized allSettled composer isolation", async () => {
    mocks.eventTestimonialFindMany.mockRejectedValue(
      new Error("private database detail"),
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(
      loadHomepageSectionData([{ type: "TESTIMONIALS" }], LOADER_ARGS),
    ).resolves.toEqual({});
    const lines = warn.mock.calls.map(([line]) => String(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("TESTIMONIALS");
    expect(lines[0]).not.toContain("private database detail");
    warn.mockRestore();
  });
});

describe("TESTIMONIALS no-JS and hostile packet rendering", () => {
  it("returns null for an absent, empty, malformed, or hostile packet", () => {
    expect(renderTestimonials(rendererContext({}), {})).toBeNull();
    expect(
      renderTestimonials(rendererContext({ testimonials: [] }), {}),
    ).toBeNull();
    expect(
      renderTestimonials(
        rendererContext({
          testimonials: "not-an-array",
        } as unknown as SectionData),
        {},
      ),
    ).toBeNull();
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("private packet detail");
        },
      },
    );
    expect(() =>
      renderTestimonials(
        rendererContext({ testimonials: [hostile] } as unknown as SectionData),
        {},
      ),
    ).not.toThrow();
    expect(
      renderTestimonials(
        rendererContext({ testimonials: [hostile] } as unknown as SectionData),
        {},
      ),
    ).toBeNull();
  });

  it("SSRs a semantic pull quote, name, poster, native controls, and required default captions", () => {
    const html = renderToStaticMarkup(
      renderTestimonials(
        rendererContext({ testimonials: [testimonial("one")] }),
        {},
      ),
    );

    expect(html).toContain("<section");
    expect(html).toContain('aria-label="Testimonials"');
    expect(html).toContain("<blockquote");
    expect(html).toContain("<cite");
    expect(html).toContain("Quote one");
    expect(html).toContain("Person one");
    expect(html).toContain("<video");
    expect(html).toContain('controls=""');
    expect(html).toContain('playsInline=""');
    expect(html).toContain('preload="none"');
    expect(html).toContain('crossorigin="anonymous"');
    expect(html).toContain('poster="https://site-org.ufs.sh/f/one-poster"');
    expect(html).toContain('type="video/mp4"');
    expect(html).toContain('kind="captions"');
    expect(html).toContain('default=""');
    expect(html).not.toContain("autoplay");
    expect(html).not.toContain("muted");
  });

  it("renders quote-only for absent or unsafe video details without dropping safe copy", () => {
    const packet = {
      testimonials: [
        testimonial("missing", { video: null }),
        testimonial("type", {
          video: {
            ...testimonial("type").video!,
            contentType: "video",
          } as unknown as HomepageTestimonial["video"],
        }),
        testimonial("type-wide", {
          video: {
            ...testimonial("type-wide").video!,
            contentType: "video/ogg",
          } as unknown as HomepageTestimonial["video"],
        }),
        testimonial("source", {
          video: {
            ...testimonial("source").video!,
            src: "https://evil.example/video.mp4",
          },
        }),
        testimonial("captions", {
          video: {
            ...testimonial("captions").video!,
            captionsSrc: "data:text/vtt,WEBVTT",
          },
        }),
        testimonial("poster", {
          video: {
            ...testimonial("poster").video!,
            posterSrc: "https://site-org.ufs.sh.evil.example/poster.jpg",
          },
        }),
      ],
    } as unknown as SectionData;

    const html = renderToStaticMarkup(
      renderTestimonials(rendererContext(packet), {}),
    );

    expect(html.match(/<blockquote/g)).toHaveLength(6);
    expect(html).toContain("Quote missing");
    expect(html).toContain("Quote type");
    expect(html).toContain("Quote type-wide");
    expect(html).toContain("Quote source");
    expect(html).toContain("Quote captions");
    expect(html).toContain("Quote poster");
    expect(html).not.toContain("<video");
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("data:text");
  });

  it("keeps the renderer source-only and the new typography at font-medium or lighter", () => {
    const rendererSource = readFileSync(
      join(process.cwd(), "src/components/homepage/testimonials.tsx"),
      "utf8",
    );
    const clientSource = readFileSync(
      join(process.cwd(), "src/components/homepage/testimonial-video.tsx"),
      "utf8",
    );

    expect(rendererSource).not.toMatch(/font-(?:semibold|bold)/);
    expect(clientSource).not.toMatch(/font-(?:semibold|bold)/);
    expect(rendererSource).not.toMatch(/@\/lib\/db/);
    expect(clientSource).not.toMatch(/@\/lib\/db/);
  });
});

describe("testimonial video playback coordination", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("pauses every other testimonial video when one starts playing", () => {
    installMotionPreference(false);
    const paused: string[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      paused.push(this.dataset.testimonialVideo ?? "");
    });

    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(TestimonialVideo, {
            testimonialId: "one",
            authorName: "Person one",
            src: "https://site-org.ufs.sh/f/one-video",
            contentType: "video/mp4",
            captionsSrc: "https://site-org.ufs.sh/f/one-captions",
            posterSrc: null,
          }),
          createElement(TestimonialVideo, {
            testimonialId: "two",
            authorName: "Person two",
            src: "https://site-org.ufs.sh/f/two-video",
            contentType: "video/webm",
            captionsSrc: "https://site-org.ufs.sh/f/two-captions",
            posterSrc: null,
          }),
        ),
      );
    });

    const videos = container.querySelectorAll("video");
    expect(videos).toHaveLength(2);
    act(() => {
      videos[0]?.dispatchEvent(new Event("play", { bubbles: true }));
    });

    expect(paused).toEqual(["two"]);
  });

  it("pauses on a live reduced-motion change, removes its listener, and permits later native replay", () => {
    const motion = installMotionPreference(false);
    const paused: string[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      paused.push(this.dataset.testimonialVideo ?? "");
    });

    act(() => {
      root.render(
        createElement(TestimonialVideo, {
          testimonialId: "one",
          authorName: "Person one",
          src: "https://site-org.ufs.sh/f/one-video",
          contentType: "video/mp4",
          captionsSrc: "https://site-org.ufs.sh/f/one-captions",
          posterSrc: null,
        }),
      );
    });
    expect(motion.listenerCount()).toBe(1);

    act(() => motion.set(true));
    expect(paused).toEqual(["one"]);

    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    act(() => {
      video?.dispatchEvent(new Event("play", { bubbles: true }));
    });
    expect(paused).toEqual(["one"]);

    act(() => root.unmount());
    expect(motion.listenerCount()).toBe(0);
    root = createRoot(container);
  });
});
