/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import TurndownService from "turndown";

/**
 * /llms-full.txt: every public event page flattened to Markdown so a language
 * model can read the whole site in one fetch. The pages themselves are the
 * source, so the file can never say something a visitor cannot see.
 */

/** Public subpages of an event, relative to its URL. Order is reading order. */
export const EVENT_PAGE_PATHS = [
  "",
  "/schedule",
  "/speakers",
  "/tracks",
  "/sessions",
  "/venue",
  "/sponsors",
  "/sponsors/prospectus",
  "/partners",
  "/get-involved",
  "/speak",
  "/cfp",
  "/scholarships",
  "/volunteers",
  "/offsite",
  "/convince-your-boss",
  "/faq",
  "/policies",
  "/recap",
  "/register",
  "/save-the-date",
] as const;

/** Index pages whose child pages (one per policy, landing page) are public too. */
const CHILD_PAGE_PREFIXES = ["/policies/", "/c/"] as const;

const MAX_PAGE_CHARS = 60_000;
/** Bounds on outbound work per request; the file is cached for an hour. */
export const MAX_EVENTS = 20;
export const MAX_CHILD_PAGES_PER_EVENT = 30;
const FETCH_CONCURRENCY = 6;

/** Like Promise.all(items.map(fn)) but with at most `limit` calls in flight. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

const turndown = new TurndownService({
  headingStyle: "atx",
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
});
turndown.addRule("dropMedia", {
  filter: (node) =>
    ["IMG", "PICTURE", "SVG"].includes(node.nodeName.toUpperCase()),
  replacement: () => "",
});
turndown.addRule("longLinks", {
  filter: (node) =>
    node.nodeName === "A" && (node.getAttribute("href") ?? "").length > 200,
  replacement: (content) => content,
});
turndown.remove([
  "script",
  "style",
  "noscript",
  "video",
  "audio",
  "iframe",
  "button",
  "form",
  "input",
  "select",
  "textarea",
  "nav",
  "header",
  "footer",
  "template",
]);

function decode(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'");
}

export type PageMarkdown = { title: string; markdown: string };

/** The page's <main> as Markdown, with root-relative links made absolute. */
export function pageToMarkdown(html: string, origin: string): PageMarkdown {
  const title = decode(
    html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "Untitled",
  ).trim();
  const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? "";
  const markdown = turndown
    .turndown(main)
    .replace(/\]\((\/[^)\s]*)\)/g, (_, href: string) => `](${origin}${href})`)
    .replace(/^(#{1,4}) /gm, "$1## ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_PAGE_CHARS);
  return { title, markdown };
}

/** Same-event child pages (policies, campaign landing pages) linked from html. */
export function childPageUrls(html: string, eventUrl: string): string[] {
  const path = new URL(eventUrl).pathname.replace(/\/$/, "");
  const found = new Set<string>();
  for (const [, raw] of html.matchAll(/href="([^"#?]+)"/g)) {
    const href = decode(raw);
    const abs = href.startsWith("/") ? new URL(eventUrl).origin + href : href;
    const rel = abs.startsWith(eventUrl) ? abs.slice(eventUrl.length) : null;
    if (rel === null && !(path && href.startsWith(`${path}/`))) continue;
    const sub = rel ?? href.slice(path.length);
    if (CHILD_PAGE_PREFIXES.some((p) => sub.startsWith(p) && sub.length > p.length)) {
      found.add(`${eventUrl}${sub}`);
    }
  }
  return [...found].sort();
}

export type LlmsEventRef = { name: string; url: string };

/**
 * Fetches one URL and returns its HTML, or null when the page is missing,
 * gated, or errored. Injected so tests never touch the network.
 */
export type PageFetcher = (url: string) => Promise<string | null>;

export async function buildLlmsFull(input: {
  origin: string;
  events: LlmsEventRef[];
  fetchPage: PageFetcher;
}): Promise<string> {
  const { origin, events, fetchPage } = input;
  const header = [
    "# ConferenceOS event sites: full content",
    "",
    `> Every public page of the events hosted at ${origin}, flattened to Markdown. Only pages visible to anyone on the web appear here. Where a page and this file differ, trust the live page.`,
  ].join("\n");

  if (events.length === 0) {
    return `${header}\n\nNo public events are published right now.\n`;
  }

  const eventBlocks: string[] = [];
  for (const event of events.slice(0, MAX_EVENTS)) {
    const sections: string[] = [`# ${event.name}`, "", `Event home: ${event.url}`];
    const seen = new Set<string>();
    const seenBodies = new Set<string>();
    const queue: string[] = EVENT_PAGE_PATHS.map((p) => `${event.url}${p}`);
    const pages = await mapLimit(queue, FETCH_CONCURRENCY, fetchPage);

    const render = (url: string, html: string | null) => {
      if (html === null || seen.has(url)) return;
      seen.add(url);
      const { title, markdown } = pageToMarkdown(html, origin);
      // /sessions renders the same page as /schedule: list it once.
      if (!markdown || seenBodies.has(markdown)) return;
      seenBodies.add(markdown);
      sections.push("", `## ${title}`, "", `URL: ${url}`, "", markdown);
    };

    const children = new Set<string>();
    queue.forEach((url, i) => {
      render(url, pages[i]);
      const html = pages[i];
      if (html) for (const child of childPageUrls(html, event.url)) children.add(child);
    });
    const childList = [...children]
      .filter((u) => !seen.has(u))
      .slice(0, MAX_CHILD_PAGES_PER_EVENT);
    const childPages = await mapLimit(childList, FETCH_CONCURRENCY, fetchPage);
    childList.forEach((url, i) => render(url, childPages[i]));

    eventBlocks.push(sections.join("\n"));
  }

  return `${header}\n\n---\n\n${eventBlocks.join("\n\n---\n\n")}\n`;
}
