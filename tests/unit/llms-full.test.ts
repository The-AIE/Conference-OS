/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import {
  buildLlmsFull,
  childPageUrls,
  pageToMarkdown,
  EVENT_PAGE_PATHS,
} from "@/lib/llms-full";

const ORIGIN = "https://events.example.org";
const EVENT = { name: "Demo Con", url: `${ORIGIN}/events/demo-con` };

const page = (title: string, body: string) =>
  `<html><head><title>${title}</title></head><body><nav>Menu</nav><main>${body}</main><footer>Foot</footer></body></html>`;

describe("pageToMarkdown", () => {
  it("keeps main content, drops chrome, absolutizes links, nests headings", () => {
    const { title, markdown } = pageToMarkdown(
      page(
        "Venue | Demo Con",
        '<h1>Venue</h1><p>Room <a href="/events/demo-con/faq">FAQ</a></p><img src="/x.png" alt="x"><script>bad()</script>',
      ),
      ORIGIN,
    );
    expect(title).toBe("Venue | Demo Con");
    expect(markdown).toContain("### Venue");
    expect(markdown).toContain(`[FAQ](${ORIGIN}/events/demo-con/faq)`);
    expect(markdown).not.toContain("Menu");
    expect(markdown).not.toContain("Foot");
    expect(markdown).not.toContain("bad()");
    expect(markdown).not.toContain("![");
  });
});

describe("childPageUrls", () => {
  it("finds policy and landing pages under the event only", () => {
    const html = `<a href="/events/demo-con/policies/refund-policy">r</a>
      <a href="/events/demo-con/c/spring">c</a>
      <a href="/events/demo-con/policies/">index</a>
      <a href="/events/other/policies/x">other</a>
      <a href="/events/demo-con/me/agenda">me</a>`;
    expect(childPageUrls(html, EVENT.url)).toEqual([
      `${EVENT.url}/c/spring`,
      `${EVENT.url}/policies/refund-policy`,
    ]);
  });
});

describe("buildLlmsFull", () => {
  it("renders reachable pages, skips gated ones, follows policy links", async () => {
    const pages: Record<string, string> = {
      [EVENT.url]: page("Demo Con", "<h1>Demo Con</h1><p>Welcome</p>"),
      [`${EVENT.url}/policies`]: page(
        "Policies",
        '<a href="/events/demo-con/policies/refund-policy">Refund</a>',
      ),
      [`${EVENT.url}/policies/refund-policy`]: page(
        "Refund",
        "<p>Full refund until May 1.</p>",
      ),
    };
    const fetched: string[] = [];
    const out = await buildLlmsFull({
      origin: ORIGIN,
      events: [EVENT],
      fetchPage: async (url) => {
        fetched.push(url);
        return pages[url] ?? null;
      },
    });
    expect(fetched).toHaveLength(EVENT_PAGE_PATHS.length + 1);
    expect(out).toContain("# Demo Con");
    expect(out).toContain("Welcome");
    expect(out).toContain("Full refund until May 1.");
    expect(out).not.toContain("/register");
  });

  it("says so when there are no public events", async () => {
    const out = await buildLlmsFull({
      origin: ORIGIN,
      events: [],
      fetchPage: async () => null,
    });
    expect(out).toContain("No public events are published right now.");
  });
});

describe("buildLlmsFull bounds", () => {
  it("caps events and child pages and limits concurrency", async () => {
    const { MAX_CHILD_PAGES_PER_EVENT, MAX_EVENTS } = await import("@/lib/llms-full");
    const manyEvents = Array.from({ length: MAX_EVENTS + 5 }, (_, i) => ({
      name: `E${i}`,
      url: `${ORIGIN}/events/e${i}`,
    }));
    let inFlight = 0;
    let peak = 0;
    const fetched: string[] = [];
    const links = Array.from(
      { length: MAX_CHILD_PAGES_PER_EVENT + 20 },
      (_, i) => `<a href="/events/e0/policies/p${i}">p</a>`,
    ).join("");
    await buildLlmsFull({
      origin: ORIGIN,
      events: manyEvents,
      fetchPage: async (url) => {
        fetched.push(url);
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight--;
        return url.endsWith("/events/e0/policies") ? page("P", links) : null;
      },
    });
    expect(fetched.some((u) => u.includes("/events/e24"))).toBe(false);
    expect(fetched.filter((u) => /e0\/policies\/p/.test(u))).toHaveLength(
      MAX_CHILD_PAGES_PER_EVENT,
    );
    expect(peak).toBeLessThanOrEqual(6);
  });
});

describe("createPageFetcher", () => {
  const html = (body: string) =>
    new Response(body, { headers: { "content-type": "text/html" } });

  it("follows same-origin redirects and never requests an off-origin Location", async () => {
    const { createPageFetcher } = await import("@/lib/llms-full-fetch");
    const calls: string[] = [];
    const impl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === `${ORIGIN}/a`)
        return new Response(null, { status: 308, headers: { location: "/b" } });
      if (url === `${ORIGIN}/b`) return html("<main>ok</main>");
      if (url === `${ORIGIN}/evil`)
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest" },
        });
      return new Response("no", { status: 404 });
    }) as typeof fetch;

    const fetchPage = createPageFetcher(ORIGIN, impl);
    expect(await fetchPage(`${ORIGIN}/a`)).toBe("<main>ok</main>");
    expect(await fetchPage(`${ORIGIN}/evil`)).toBeNull();
    expect(calls).not.toContain("http://169.254.169.254/latest");
    expect(await fetchPage("https://other.example/x")).toBeNull();
  });

  it("gives up on redirect loops and oversized bodies", async () => {
    const { createPageFetcher, MAX_BODY_BYTES } = await import("@/lib/llms-full-fetch");
    const loop = (async () =>
      new Response(null, { status: 301, headers: { location: "/loop" } })) as typeof fetch;
    expect(await createPageFetcher(ORIGIN, loop)(`${ORIGIN}/loop`)).toBeNull();

    const big = (async () => html("x".repeat(MAX_BODY_BYTES + 10))) as typeof fetch;
    expect(await createPageFetcher(ORIGIN, big)(`${ORIGIN}/big`)).toBeNull();
  });
});
