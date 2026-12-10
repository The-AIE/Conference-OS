/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Matcher for public YouTube RSS plus Meetup past-event GraphQL.
// Conference-os-specific wiring (which group, which channel) lives in ../index.ts.
/**
 * recordings.mjs — recordings from two public sources: a YouTube channel RSS
 * (what is public) and Meetup's past-event GraphQL (the description and date).
 *
 * ADD-ONLY. Hand edits always win. The sync never removes or rewrites an
 * existing entry, keyed by youtubeId. A video that falls off the RSS stays in
 * the file; a Meetup description that changed is ignored for entries already
 * present. New rows are the only writes.
 *
 * Private and unlisted videos never appear in the channel's public RSS, so a
 * video not in that feed is never added. Other videos on the same channel stay
 * out unless they match an ONLINE Meetup event on title overlap inside the
 * 45-day window.
 *
 * CANNOT-EVALUATE IS A FAILURE. A missing group or channel, a non-200, a
 * GraphQL `errors` array, or a wrong-shaped body fails the run and leaves the
 * file untouched. That is never reported as "no recordings".
 */
import { ContentSyncError } from "./errors.mjs";
import { fetchText } from "./http.mjs";
import { toOffsetIso } from "./tz.mjs";
import { codePointOfCharRef, xmlEntryElements, XmlWellFormedError } from "./xml.mjs";

export const MEETUP_GQL_URL = "https://www.meetup.com/gql2";
const YOUTUBE_RSS_PREFIX = "https://www.youtube.com/feeds/videos.xml?channel_id=";
const YOUTUBE_CHANNEL_RE = /^UC[A-Za-z0-9_-]{22}$/;
const MEETUP_GROUP_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Public Atom feed for one channel. A missing or malformed id throws. */
export function youtubeRssUrlForChannel(channelId) {
  if (typeof channelId !== "string" || !YOUTUBE_CHANNEL_RE.test(channelId)) {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "youtube", field: "channelId" });
  }
  return `${YOUTUBE_RSS_PREFIX}${channelId}`;
}

/** Meetup group urlname. A missing or malformed slug throws; it is never guessed. */
export function assertMeetupGroup(meetupGroup) {
  if (typeof meetupGroup !== "string" || !MEETUP_GROUP_RE.test(meetupGroup)) {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "meetupGroup" });
  }
  return meetupGroup;
}
export const TIME_ZONE = "America/New_York";
/** Video published, as a calendar date, must fall 0–45 days after the event. */
export const MATCH_WINDOW_DAYS = 45;
/**
 * Overlap coefficient |A∩B|/min(|A|,|B|) after title normalisation.
 * The Tokenomics pair is overlap 1.0 with Jaccard only 0.25 (Meetup title is
 * two tokens, the YouTube title adds a subtitle). A Jaccard floor of 0.25
 * would also accept conference talks that share a couple of generic words.
 * Overlap 0.6 requires the shorter title to be mostly contained in the longer
 * one, which is the actual YouTube-vs-Meetup pattern. The two-token floor
 * counts distinct tokens: Tokenomics itself ("tokenomics","101"). Repeating
 * one shared word ("AI AI") does not make a second token.
 */
export const TITLE_OVERLAP_MIN = 0.6;
export const MIN_SHARED_TOKENS = 2;
export const SUMMARY_LIMIT = 320;
/**
 * Meetup gql2 groupByUrlname.events accepts sort: SortOrder (ASC|DESC) and
 * filter: GroupEventFilter (afterDateTime). Verified live 2026-09-25: sort
 * DESC is newest-first, and afterDateTime plus status PAST returned the
 * match window in one page (24 events, 2026-03-03 through 2026-09-22, hasNextPage
 * false). Cutoff is the oldest RSS video's publish day minus the 45-day window,
 * sent as T00:00:00-04:00 so an evening ET event on that day is still included.
 * Cap at 2 pages (60 events). Still paging after that is a failure, not a
 * partial list. A shared 60s AbortSignal covers RSS plus these pages; overrun
 * throws SOURCE_BUDGET so the cron marks recordings failed and still commits
 * the other sources. Worst case without the abort is 3 × 15s = 45s.
 */
export const MEETUP_PAGE_SIZE = 30;
export const MEETUP_MAX_PAGES = 2;
/** Shared deadline for the recordings source, RSS and Meetup together. */
export const RECORDINGS_BUDGET_MS = 60_000;

const MEETUP_QUERY = `query($u:String!,$c:String,$d:DateTime){groupByUrlname(urlname:$u){events(first:30,status:PAST,sort:DESC,after:$c,filter:{afterDateTime:$d}){pageInfo{hasNextPage endCursor}edges{node{id title dateTime eventType eventUrl description}}}}}`;
const MEETUP_EVENT_URL = /^https:\/\/www\.meetup\.com\/([a-z0-9]+(?:-[a-z0-9]+)*)\/events\/\d+\/$/;
const YOUTUBE_ID = /^[\w-]{11}$/;
const STOPWORDS = new Set(["a", "an", "the", "and", "or", "of", "to", "for", "in", "on", "at", "with", "your", "you", "how", "why", "what"]);
const BOILERPLATE = /lunch\s*(&|and)\s*learn\s+series|application form|\brsvp\b|video link|free to attend|https?:\/\//i;
const BANNED_SENTENCE = /\bfree\b|hour-long|replay/i;
const ABOUT =
  "Reviewed recordings for this deployment. Newest first. The sync adds an entry when a public YouTube video matches an online Meetup event (title overlap and published 0-45 days after the event). Hand edits always win: the sync never removes or rewrites an existing entry. durationMinutes and presenter stay null until a person fills them in.";

const DEFAULTS = Object.freeze({ timeoutMs: 15_000, maxResponseBytes: 5 * 1024 * 1024 });
const API_CODES = Object.freeze({
  unreachable: "API_UNREACHABLE",
  redirected: "API_REDIRECTED",
  status: "API_STATUS",
  tooLarge: "API_TOO_LARGE",
});

function dayInZone(iso, timeZone = TIME_ZONE) {
  const epoch = Date.parse(iso);
  if (!Number.isFinite(epoch)) return null;
  return toOffsetIso(epoch, timeZone).slice(0, 10);
}

function daysBetween(earlierDay, laterDay) {
  const a = Date.parse(`${earlierDay}T00:00:00Z`);
  const b = Date.parse(`${laterDay}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

function decodeXml(value) {
  return value.replace(/&([^;]*);/g, (match, body) => {
    if (body === "lt") return "<";
    if (body === "gt") return ">";
    if (body === "quot") return '"';
    if (body === "apos") return "'";
    if (body === "amp") return "&";
    const cp = codePointOfCharRef(body);
    return cp == null ? match : String.fromCodePoint(cp);
  });
}

function isTagWs(c) {
  return c === " " || c === "\n" || c === "\r" || c === "\t";
}

function isTagNameStart(c) {
  return /[A-Za-z_:]/.test(c);
}

function isTagNameChar(c) {
  return /[A-Za-z0-9_:.-]/.test(c);
}

/** Quote-aware tag scan. A ">" inside a quoted attribute does not end the tag. */
function readTag(block, i) {
  if (block[i] !== "<") return null;
  let j = i + 1;
  const closing = block[j] === "/";
  if (closing) j += 1;
  if (j >= block.length || !isTagNameStart(block[j])) return null;
  const nameStart = j;
  j += 1;
  while (j < block.length && isTagNameChar(block[j])) j += 1;
  const raw = block.slice(nameStart, j);
  const colon = raw.lastIndexOf(":");
  const local = colon === -1 ? raw : raw.slice(colon + 1);
  if (closing) {
    while (j < block.length && isTagWs(block[j])) j += 1;
    if (block[j] !== ">") return null;
    return { local, selfClosing: false, closing: true, end: j + 1 };
  }
  for (;;) {
    if (j >= block.length) return null;
    if (block.startsWith("/>", j)) return { local, selfClosing: true, closing: false, end: j + 2 };
    if (block[j] === ">") return { local, selfClosing: false, closing: false, end: j + 1 };
    if (!isTagWs(block[j])) return null;
    while (j < block.length && isTagWs(block[j])) j += 1;
    if (block.startsWith("/>", j)) return { local, selfClosing: true, closing: false, end: j + 2 };
    if (block[j] === ">") return { local, selfClosing: false, closing: false, end: j + 1 };
    if (!isTagNameStart(block[j])) return null;
    j += 1;
    while (j < block.length && isTagNameChar(block[j])) j += 1;
    while (j < block.length && isTagWs(block[j])) j += 1;
    if (block[j] !== "=") return null;
    j += 1;
    while (j < block.length && isTagWs(block[j])) j += 1;
    const q = block[j];
    if (q !== '"' && q !== "'") return null;
    j += 1;
    while (j < block.length && block[j] !== q) j += 1;
    if (j >= block.length) return null;
    j += 1;
  }
}

function findElement(block, localName) {
  let i = 0;
  while (i < block.length) {
    const lt = block.indexOf("<", i);
    if (lt < 0) return null;
    if (block.startsWith("<![CDATA[", lt)) {
      const end = block.indexOf("]]>", lt + 9);
      i = end < 0 ? block.length : end + 3;
      continue;
    }
    if (block.startsWith("<!--", lt)) {
      const end = block.indexOf("-->", lt + 4);
      i = end < 0 ? block.length : end + 3;
      continue;
    }
    if (block.startsWith("<?", lt)) {
      const end = block.indexOf("?>", lt + 2);
      i = end < 0 ? block.length : end + 2;
      continue;
    }
    const tag = readTag(block, lt);
    if (!tag) {
      i = lt + 1;
      continue;
    }
    if (!tag.closing && tag.local === localName) return { selfClosing: tag.selfClosing, openEnd: tag.end };
    i = tag.end;
  }
  return null;
}

/**
 * Character data of the first element with this local name.
 * CDATA is literal text: markup and references inside it are not expanded.
 * Child tags are skipped; their text is kept. A quoted ">" on the start tag
 * is not part of the text.
 */
function elementText(block, i, localName) {
  let out = "";
  let depth = 1;
  while (i < block.length && depth > 0) {
    if (block.startsWith("<![CDATA[", i)) {
      const end = block.indexOf("]]>", i + 9);
      if (end < 0) break;
      out += block.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    if (block.startsWith("<!--", i)) {
      const end = block.indexOf("-->", i + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (block.startsWith("<?", i)) {
      const end = block.indexOf("?>", i + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    if (block[i] === "<") {
      const tag = readTag(block, i);
      if (!tag) break;
      if (tag.closing && tag.local === localName) {
        depth -= 1;
        if (depth === 0) return out;
      } else if (!tag.closing && !tag.selfClosing && tag.local === localName) {
        depth += 1;
      }
      i = tag.end;
      continue;
    }
    const next = block.indexOf("<", i);
    const chunk = next < 0 ? block.slice(i) : block.slice(i, next);
    out += decodeXml(chunk);
    i = next < 0 ? block.length : next;
  }
  return out;
}

function tagText(block, localName) {
  const start = findElement(block, localName);
  if (!start || start.selfClosing) return "";
  return elementText(block, start.openEnd, localName).trim();
}

/** Lowercase, strip the series prefix and trailing "| name" segments, "&"→"and", drop punctuation. */
export function normalizeTitle(value) {
  if (typeof value !== "string") return "";
  let t = value.toLowerCase().trim();
  t = t.replace(/^lunch\s*(?:&|and)\s*learn:\s*/, "");
  t = t.replace(/(?:\s*\|\s*[^|]+)+$/g, "");
  t = t.replace(/&/g, " and ");
  t = t.replace(/[^\p{L}\p{N}\s]+/gu, " ");
  return t.replace(/\s+/g, " ").trim();
}

export function titleTokens(value) {
  return normalizeTitle(value)
    .split(" ")
    .filter((tok) => tok && !STOPWORDS.has(tok));
}

/** Overlap coefficient of normalised title tokens. */
export function titleOverlap(a, b) {
  const left = new Set(titleTokens(a));
  const right = new Set(titleTokens(b));
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const tok of left) if (right.has(tok)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

/** Distinct shared tokens. Repeating "AI AI" must not count as two. */
export function sharedTokenCount(a, b) {
  const left = new Set(titleTokens(a));
  const right = new Set(titleTokens(b));
  let shared = 0;
  for (const tok of left) if (right.has(tok)) shared += 1;
  return shared;
}

export function displayTitle(meetupTitle) {
  return String(meetupTitle)
    .replace(/^lunch\s*(?:&|and)\s*learn:\s*/i, "")
    .replace(/ — /g, ": ")
    .trim();
}

export function recordingFormat(meetupTitle) {
  return /workshop/i.test(meetupTitle) ? "Workshop" : "Lunch and learn";
}

export function normalizeMeetupUrl(url, meetupGroup) {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  const withSlash = trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
  const match = MEETUP_EVENT_URL.exec(withSlash);
  if (!match) return null;
  // A caller that knows its group must not accept another group's event.
  // Omitting the group keeps the shape check used for stored rows.
  if (meetupGroup != null && match[1] !== meetupGroup) return null;
  return withSlash;
}

export function stripMarkdown(text) {
  return String(text)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\\([^\s])/g, "$1");
}

function splitSentences(text) {
  const parts = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
  return parts.map((s) => s.replace(/\s+/g, " ").trim()).filter((s) => s.length > 1);
}

/**
 * Hard cap. Whole sentences are preferred; a first sentence that itself
 * exceeds SUMMARY_LIMIT is cut at the last word boundary that leaves room
 * for "…". A single token longer than the limit has no boundary, so it is
 * cut on the character budget instead of being returned whole or dropped —
 * length must never exceed the card limit.
 */
function capToLimit(text) {
  const room = SUMMARY_LIMIT - 1;
  const space = text.lastIndexOf(" ", room);
  let slice = text.slice(0, space > 0 ? space : room).replace(/[\s,;:–—-]+$/u, "");
  if (!slice) slice = text.slice(0, room);
  const capped = `${slice}…`;
  return capped.length <= SUMMARY_LIMIT ? capped : `${text.slice(0, room)}…`;
}

/**
 * Deterministic excerpt of a Meetup description: drop markdown, drop boilerplate
 * paragraphs, drop sentences the /webinars copy gate rejects, then whole
 * sentences up to SUMMARY_LIMIT. A first sentence longer than the limit is
 * hard-capped (see capToLimit). Returns null when nothing usable remains.
 */
export function excerptSummary(description) {
  if (typeof description !== "string" || !description.trim()) return null;
  const paragraphs = stripMarkdown(description)
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .filter((p) => !BOILERPLATE.test(p));
  const sentences = splitSentences(paragraphs.join(" ")).filter((s) => !BANNED_SENTENCE.test(s));
  if (sentences.length === 0) return null;
  let out = "";
  for (const sentence of sentences) {
    const next = out ? `${out} ${sentence}` : sentence;
    if (next.length <= SUMMARY_LIMIT) {
      out = next;
      continue;
    }
    if (!out) return capToLimit(sentence);
    break;
  }
  return out || null;
}

export function parseYoutubeRss(body) {
  if (typeof body !== "string") throw new ContentSyncError("FEED_MALFORMED", { source: "youtube" });
  const text = body.charCodeAt(0) === 0xfeff ? body.slice(1) : body;
  const trimmed = text.trim();
  const opens = trimmed.startsWith("<?xml") || trimmed.startsWith("<feed");
  const hasFeed = /<feed[\s>]/i.test(text) && /<\/feed>/i.test(text);
  if (!opens || !hasFeed) throw new ContentSyncError("FEED_MALFORMED", { source: "youtube" });

  // Entry open/close counts miss an unclosed child (media:group) inside a
  // balanced entry. The whole document has to be well-formed before any
  // video id is read; otherwise one valid sibling is a committable partial.
  let blocks;
  try {
    blocks = xmlEntryElements(text);
  } catch (err) {
    if (err instanceof XmlWellFormedError) {
      throw new ContentSyncError("FEED_MALFORMED", { source: "youtube", reason: err.reason });
    }
    throw err;
  }

  const videos = [];
  const seen = new Set();
  for (const block of blocks) {
    const youtubeId = tagText(block, "videoId");
    const title = tagText(block, "title");
    const published = tagText(block, "published");
    const publishedDay = published ? dayInZone(published) : null;
    // A complete entry we cannot read is a parse failure, not a video to skip.
    if (!YOUTUBE_ID.test(youtubeId) || !title || !publishedDay) {
      throw new ContentSyncError("FEED_MALFORMED", { source: "youtube", field: "entry" });
    }
    if (seen.has(youtubeId)) continue;
    seen.add(youtubeId);
    videos.push({ youtubeId, title, published, publishedDay });
  }
  if (blocks.length > 0 && videos.length === 0) {
    throw new ContentSyncError("FEED_MALFORMED", { source: "youtube" });
  }
  return videos;
}

function parseMeetupPage(raw, meetupGroup) {
  const group = assertMeetupGroup(meetupGroup);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "root" });
  }
  if (Array.isArray(raw.errors) && raw.errors.length > 0) {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "errors" });
  }
  const groupNode = raw.data?.groupByUrlname;
  if (!groupNode || typeof groupNode !== "object") {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "groupByUrlname" });
  }
  const events = groupNode.events;
  if (!events || typeof events !== "object") {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "events" });
  }
  if (!Array.isArray(events.edges)) {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "edges" });
  }
  if (!events.pageInfo || typeof events.pageInfo !== "object" || Array.isArray(events.pageInfo)) {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "pageInfo" });
  }
  const pageInfo = events.pageInfo;
  // Missing or non-boolean hasNextPage used to look like "no further pages".
  if (typeof pageInfo.hasNextPage !== "boolean") {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "hasNextPage" });
  }
  const endCursor = pageInfo.endCursor;
  if (pageInfo.hasNextPage) {
    if (typeof endCursor !== "string" || !endCursor) {
      throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "endCursor" });
    }
  } else if (endCursor != null && typeof endCursor !== "string") {
    throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "endCursor" });
  }
  const nodes = [];
  for (const edge of events.edges) {
    if (!edge || typeof edge !== "object" || Array.isArray(edge)) {
      throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "edge" });
    }
    const node = edge.node;
    if (!node || typeof node !== "object" || Array.isArray(node)) {
      throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "node" });
    }
    const meetupUrl = normalizeMeetupUrl(node.eventUrl, group);
    const recordedOn = typeof node.dateTime === "string" ? dayInZone(node.dateTime) : null;
    if (typeof node.title !== "string" || !node.title.trim()) {
      throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "title" });
    }
    if (!recordedOn) throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "dateTime" });
    if (typeof node.eventType !== "string" || !node.eventType.trim()) {
      throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "eventType" });
    }
    if (!meetupUrl) throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "eventUrl" });
    if (typeof node.description !== "string") {
      throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "description" });
    }
    nodes.push({
      id: typeof node.id === "string" ? node.id : meetupUrl,
      title: node.title.trim(),
      dateTime: node.dateTime,
      eventType: node.eventType,
      eventUrl: meetupUrl,
      meetupUrl,
      recordedOn,
      description: node.description,
    });
  }
  return {
    nodes,
    hasNextPage: pageInfo.hasNextPage,
    endCursor: pageInfo.hasNextPage ? endCursor : typeof endCursor === "string" && endCursor ? endCursor : null,
  };
}

export async function fetchYoutubeRss({ fetchImpl, url, signal, timeoutMs = DEFAULTS.timeoutMs } = {}) {
  const channelId = typeof url === "string" && url.startsWith(YOUTUBE_RSS_PREFIX) ? url.slice(YOUTUBE_RSS_PREFIX.length) : "";
  const feedUrl = youtubeRssUrlForChannel(channelId);
  return fetchText({
    source: "youtube",
    url: feedUrl,
    fetchImpl,
    signal,
    timeoutMs,
    maxResponseBytes: DEFAULTS.maxResponseBytes,
    headers: { Accept: "application/atom+xml, application/xml, text/xml;q=0.9", "User-Agent": "conference-os recordings sync" },
  });
}

export async function fetchMeetupPastPage({ fetchImpl, url = MEETUP_GQL_URL, meetupGroup, cursor = null, afterDateTime, signal, timeoutMs = DEFAULTS.timeoutMs } = {}) {
  const group = assertMeetupGroup(meetupGroup);
  const text = await fetchText({
    source: "meetup",
    url,
    fetchImpl,
    method: "POST",
    signal,
    timeoutMs,
    maxResponseBytes: DEFAULTS.maxResponseBytes,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": "conference-os recordings sync",
    },
    body: JSON.stringify({ query: MEETUP_QUERY, variables: { u: group, c: cursor, d: afterDateTime } }),
    codes: API_CODES,
  });
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ContentSyncError("API_BAD_JSON", { source: "meetup" });
  }
  return parseMeetupPage(raw, group);
}

function shiftDay(day, deltaDays) {
  const epoch = Date.parse(`${day}T00:00:00Z`) + deltaDays * 86_400_000;
  return new Date(epoch).toISOString().slice(0, 10);
}

/** Oldest RSS publish day minus the match window, as a Meetup DateTime. */
export function matchCutoff(videos) {
  const days = videos.map((v) => v.publishedDay).filter((d) => typeof d === "string").sort();
  if (days.length === 0) return null;
  return `${shiftDay(days[0], -MATCH_WINDOW_DAYS)}T00:00:00-04:00`;
}

function budgetError(limit) {
  return new ContentSyncError("SOURCE_BUDGET", { source: "recordings", limit });
}

async function requestWithinBudget({ fetchImpl, signal, deadline, budgetMs, request }) {
  const remaining = deadline == null ? DEFAULTS.timeoutMs : Math.max(1, deadline - Date.now());
  const timeoutMs = Math.min(DEFAULTS.timeoutMs, remaining);
  const clampedToDeadline = deadline != null && timeoutMs === remaining;
  let clampedTimeoutFired = false;
  const requestFetch = (url, init) => {
    if (clampedToDeadline) {
      init?.signal?.addEventListener(
        "abort",
        () => {
          if (init.signal.aborted && !signal?.aborted) clampedTimeoutFired = true;
        },
        { once: true }
      );
    }
    return (fetchImpl ?? globalThis.fetch)(url, init);
  };

  try {
    const result = await request({ fetchImpl: requestFetch, timeoutMs });
    if (clampedTimeoutFired || signal?.aborted || (deadline != null && Date.now() >= deadline)) {
      throw budgetError(budgetMs);
    }
    return result;
  } catch (err) {
    if (clampedTimeoutFired) throw budgetError(budgetMs);
    throw err;
  }
}

export async function fetchMeetupPastEvents({ fetchImpl, url = MEETUP_GQL_URL, meetupGroup, afterDateTime, signal, deadline, budgetMs = RECORDINGS_BUDGET_MS } = {}) {
  const group = assertMeetupGroup(meetupGroup);
  const events = [];
  let cursor = null;
  for (let page = 0; page < MEETUP_MAX_PAGES; page += 1) {
    if (signal?.aborted || (deadline != null && Date.now() >= deadline)) throw budgetError(budgetMs);
    const { nodes, hasNextPage, endCursor } = await requestWithinBudget({
      fetchImpl,
      signal,
      deadline,
      budgetMs,
      request: ({ fetchImpl: requestFetch, timeoutMs }) =>
        fetchMeetupPastPage({
          fetchImpl: requestFetch,
          url,
          meetupGroup: group,
          cursor,
          afterDateTime,
          signal,
          timeoutMs,
        }),
    });
    events.push(...nodes);
    if (!hasNextPage) return events;
    if (!endCursor) throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", field: "endCursor" });
    cursor = endCursor;
  }
  throw new ContentSyncError("API_BAD_SHAPE", { source: "meetup", reason: "truncated" });
}

function existingList(previous) {
  if (previous == null) throw new ContentSyncError("FILE_MISSING", { source: "recordings" });
  if (typeof previous !== "object" || Array.isArray(previous) || !Array.isArray(previous.recordings)) {
    throw new ContentSyncError("FILE_BAD_SHAPE", { source: "recordings", field: "recordings" });
  }
  return previous.recordings;
}

function pickEvent(video, events, usedUrls) {
  let best = null;
  let bestScore = -1;
  let bestDelta = Infinity;
  for (const event of events) {
    if (event.eventType !== "ONLINE") continue;
    if (usedUrls.has(event.meetupUrl)) continue;
    const delta = daysBetween(event.recordedOn, video.publishedDay);
    if (delta == null || delta < 0 || delta > MATCH_WINDOW_DAYS) continue;
    if (sharedTokenCount(video.title, event.title) < MIN_SHARED_TOKENS) continue;
    const score = titleOverlap(video.title, event.title);
    if (score < TITLE_OVERLAP_MIN) continue;
    if (score > bestScore || (score === bestScore && delta < bestDelta)) {
      best = event;
      bestScore = score;
      bestDelta = delta;
    }
  }
  return best;
}

function buildEntry(video, event) {
  const summary = excerptSummary(event.description);
  if (!summary) return { reason: "no_summary" };
  return {
    entry: {
      youtubeId: video.youtubeId,
      title: displayTitle(event.title),
      format: recordingFormat(event.title),
      recordedOn: event.recordedOn,
      durationMinutes: null,
      presenter: null,
      summary,
      meetupUrl: event.meetupUrl,
      source: "sync",
    },
  };
}

function sortRecordings(existing, added) {
  const rows = [
    ...existing.map((r, i) => ({ r, i, existing: true })),
    ...added.map((r, i) => ({ r, i, existing: false })),
  ];
  rows.sort((a, b) => {
    if (a.r.recordedOn !== b.r.recordedOn) return a.r.recordedOn < b.r.recordedOn ? 1 : -1;
    if (a.existing !== b.existing) return a.existing ? -1 : 1;
    return a.i - b.i;
  });
  return rows.map((row) => row.r);
}

export function buildPayload(recordings, { checkedAt } = {}) {
  return { _about: ABOUT, checkedAt, recordings };
}

/**
 * Fetch + match + wrap. No filesystem access. Used by the CLI and the cron.
 * Returns the previous payload object unchanged when nothing was added, so an
 * unchanged run is byte-identical and the cron commits nothing.
 */
export async function syncRecordings({ previous, syncedAt = new Date().toISOString(), fetchImpl, budgetMs = RECORDINGS_BUDGET_MS, meetupGroup, youtubeChannelId } = {}) {
  // Validate before any fetch. A missing group or channel is not "no videos".
  const source = {
    meetupGroup: assertMeetupGroup(meetupGroup),
    youtubeRssUrl: youtubeRssUrlForChannel(youtubeChannelId),
  };
  const existing = existingList(previous);
  const controller = new AbortController();
  const deadline = Date.now() + budgetMs;
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    return await syncRecordingsWithinBudget({ previous, existing, syncedAt, fetchImpl, signal: controller.signal, deadline, budgetMs, source });
  } catch (err) {
    if (controller.signal.aborted || Date.now() >= deadline) throw budgetError(budgetMs);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function syncRecordingsWithinBudget({ previous, existing, syncedAt, fetchImpl, signal, deadline, budgetMs, source }) {
  if (signal.aborted || Date.now() >= deadline) throw budgetError(budgetMs);
  const rssBody = await requestWithinBudget({
    fetchImpl,
    signal,
    deadline,
    budgetMs,
    request: ({ fetchImpl: requestFetch, timeoutMs }) =>
      fetchYoutubeRss({
        fetchImpl: requestFetch,
        url: source.youtubeRssUrl,
        signal,
        timeoutMs,
      }),
  });
  if (signal.aborted || Date.now() >= deadline) throw budgetError(budgetMs);
  const videos = parseYoutubeRss(rssBody);
  const afterDateTime = matchCutoff(videos);
  const events = afterDateTime
    ? await fetchMeetupPastEvents({ fetchImpl, meetupGroup: source.meetupGroup, afterDateTime, signal, deadline, budgetMs })
    : [];

  const knownIds = new Set(existing.map((r) => r && r.youtubeId).filter((id) => typeof id === "string"));
  const usedUrls = new Set(
    existing.map((r) => (r && typeof r.meetupUrl === "string" ? normalizeMeetupUrl(r.meetupUrl) : null)).filter(Boolean)
  );

  const unmatched = [];
  const added = [];
  for (const video of videos) {
    if (knownIds.has(video.youtubeId)) continue;
    const event = pickEvent(video, events, usedUrls);
    if (!event) {
      unmatched.push({ youtubeId: video.youtubeId, reason: "no_match" });
      continue;
    }
    const built = buildEntry(video, event);
    if (!built.entry) {
      unmatched.push({ youtubeId: video.youtubeId, reason: built.reason });
      continue;
    }
    usedUrls.add(event.meetupUrl);
    knownIds.add(video.youtubeId);
    added.push(built.entry);
  }

  if (added.length === 0) {
    return { payload: previous, added: 0, unmatched };
  }

  const recordings = sortRecordings(existing, added);
  const checkedAt = (typeof syncedAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(syncedAt) ? syncedAt : new Date().toISOString()).slice(0, 10);
  return { payload: buildPayload(recordings, { checkedAt }), added: added.length, unmatched };
}
