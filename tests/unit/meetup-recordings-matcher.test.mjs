/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Pins the matcher conference-os runs in src/lib/meetup-recordings/source/recordings.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test, vi } from "vitest";
import {
  excerptSummary,
  MEETUP_MAX_PAGES,
  normalizeMeetupUrl,
  parseYoutubeRss,
  sharedTokenCount,
  syncRecordings as syncRecordingsWithSource,
  titleOverlap,
  youtubeRssUrlForChannel,
  MEETUP_GQL_URL,
} from "../../src/lib/meetup-recordings/source/recordings.mjs";

const SOURCE = {
  meetupGroup: "example-conf",
  youtubeChannelId: "UCexampleconfchannelidx1",
};
const RSS_URL = youtubeRssUrlForChannel(SOURCE.youtubeChannelId);
const syncRecordings = (opts = {}) => syncRecordingsWithSource({ ...SOURCE, ...opts });

const RSS_VIBE = "Lunch &amp; Learn: Vibe Coding, Take Two — Ship Production Apps";
const RSS_TOKENOMICS = "Lunch &amp; Learn: Tokenomics 101 — Why Your AI Bill Keeps Climbing";
const RSS_GRANITE = "Building Agents with Granite Workshop | Alex Example of Acme";
const RSS_TALK = "Agents Don't Ship Themselves | Sam Example | Acme";
const MEETUP_VIBE = "Lunch and Learn: Vibe Coding, Take Two — Drop the Vibes, Ship Production Apps";
const MEETUP_TOKENOMICS = "Lunch and Learn: Tokenomics 101";
const MEETUP_GRANITE = "Lunch & Learn: Building Agents with Granite Workshop";

const VIBE_DESC = `In Part One, you saw how AI can build a working web app from a plain-English description. Now for the honest follow-up: **what does it take to ship something real?**
An app customers actually use. An app that handles data you care about.

**Free to attend.** The video link will be visible after you RSVP.`;

const TOKENOMICS_DESC = `Leaders across industries are moving fast on AI, but very few can explain why the bill keeps climbing while the plan price stays the same. That gap is tokenomics, and it is quietly shaping what AI actually costs your team.

In this Lunch and Learn, Alex Example breaks down how these tools bill by consumption and the habits that stretch a paid plan or a free tier a lot further.

This webinar will present a brief primer on tokenomics across three horizons.`;

const GRANITE_DESC = `In this workshop, we will explore writing AI agents using sample models.

**This event is conducted in partnership with Acme, [Example Conf](https://example.org/partners), and [Example Lab](https://example.org/lab).**`;

const rss = (...entries) =>
  `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">${entries.join("")}</feed>`;
const entry = ({ id, title, published }) =>
  `<entry><yt:videoId>${id}</yt:videoId><title>${title}</title><published>${published}</published></entry>`;

function gqlPage(nodes, { hasNextPage = false, endCursor = null } = {}) {
  return {
    data: {
      groupByUrlname: {
        events: {
          pageInfo: { hasNextPage, endCursor },
          edges: nodes.map((node) => ({ node })),
        },
      },
    },
  };
}

function event({ id, title, dateTime, eventType = "ONLINE", eventUrl, description }) {
  return {
    id,
    title,
    dateTime,
    eventType,
    eventUrl: eventUrl ?? `https://www.meetup.com/example-conf/events/${id}/`,
    description: description ?? "A useful session about the topic at hand.",
  };
}

const response = (body, init = {}) => ({
  ok: (init.status ?? 200) >= 200 && (init.status ?? 200) < 300,
  status: init.status ?? 200,
  headers: new Headers(),
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

function fetchFor({ rssBody, pages, byUrl }) {
  const queue = Array.isArray(pages) ? [...pages] : [];
  return async (url, init) => {
    if (byUrl && byUrl[url]) return byUrl[url](url, init);
    if (String(url).includes("videos.xml")) return response(rssBody);
    if (String(url).includes("gql2")) {
      if (queue.length === 0) throw new Error("unexpected meetup page");
      return response(queue.shift());
    }
    throw new Error(`unexpected url ${url}`);
  };
}

const previousOf = (recordings, checkedAt = "2026-09-25") => ({
  _about: "hand curated",
  checkedAt,
  recordings,
});

const HAND = Object.freeze({
  youtubeId: "1hEOLLkGb2Y",
  title: "HAND EDITED TITLE",
  format: "Lunch and learn",
  recordedOn: "2026-09-15",
  durationMinutes: 74,
  presenter: { name: "Alex Example", affiliation: "Acme" },
  summary: "hand-written summary that must not change",
  meetupUrl: "https://www.meetup.com/example-conf/events/316064602/",
});

test("the two real pairs match and Granite (63 days) does not", async () => {
  // Non-vacuity: drop MATCH_WINDOW_DAYS and Granite would be added; drop overlap and Tokenomics would not.
  const previous = previousOf([]);
  const { payload, unmatched } = await syncRecordings({
    previous,
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(
        entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" }),
        entry({ id: "iXQJ9OJdb1A", title: RSS_TOKENOMICS, published: "2026-09-09T15:48:42+00:00" }),
        entry({ id: "On9BnkN1M0s", title: RSS_GRANITE, published: "2026-05-20T19:13:31+00:00" })
      ),
      pages: [
        gqlPage([
          event({ id: "313538303", title: MEETUP_GRANITE, dateTime: "2026-03-18T12:00:00-04:00", description: GRANITE_DESC }),
          event({ id: "315778583", title: MEETUP_TOKENOMICS, dateTime: "2026-09-01T12:00:00-04:00", description: TOKENOMICS_DESC }),
          event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC }),
        ]),
      ],
    }),
  });
  const ids = payload.recordings.map((r) => r.youtubeId);
  assert.deepEqual(ids, ["1hEOLLkGb2Y", "iXQJ9OJdb1A"]);
  assert.equal(payload.recordings[0].title, "Vibe Coding, Take Two: Drop the Vibes, Ship Production Apps");
  assert.equal(payload.recordings[0].recordedOn, "2026-09-15");
  assert.equal(payload.recordings[0].durationMinutes, null);
  assert.equal(payload.recordings[0].presenter, null);
  assert.equal(payload.recordings[0].source, "sync");
  assert.equal(payload.recordings[0].format, "Lunch and learn");
  assert.equal(payload.recordings[1].title, "Tokenomics 101");
  assert.equal(payload.recordings[1].recordedOn, "2026-09-01");
  assert.deepEqual(unmatched.map((u) => u.youtubeId), ["On9BnkN1M0s"]);
  assert.ok(titleOverlap(RSS_VIBE.replace(/&amp;/g, "&"), MEETUP_VIBE) >= 0.6);
  assert.ok(titleOverlap("Lunch & Learn: Tokenomics 101 — Why Your AI Bill Keeps Climbing", MEETUP_TOKENOMICS) >= 0.6);
});

test("a conference talk stays out even when an online event is in the date window", async () => {
  const { payload, unmatched } = await syncRecordings({
    previous: previousOf([]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "talkTalkTa1", title: RSS_TALK, published: "2026-09-16T12:00:00+00:00" })),
      pages: [gqlPage([event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC })])],
    }),
  });
  assert.equal(payload.recordings.length, 0);
  assert.deepEqual(unmatched, [{ youtubeId: "talkTalkTa1", reason: "no_match" }]);
});

test("one-to-one: an event already used cannot match a second candidate", async () => {
  const { payload, unmatched } = await syncRecordings({
    previous: previousOf([]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(
        entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" }),
        entry({ id: "aaaaaaaaaaa", title: RSS_VIBE, published: "2026-09-16T18:00:00+00:00" })
      ),
      pages: [gqlPage([event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC })])],
    }),
  });
  assert.deepEqual(payload.recordings.map((r) => r.youtubeId), ["1hEOLLkGb2Y"]);
  assert.deepEqual(unmatched, [{ youtubeId: "aaaaaaaaaaa", reason: "no_match" }]);
});

test("hand entries stay byte-identical when RSS drops them and Meetup rewrites the description", async () => {
  const previous = previousOf([HAND]);
  const { payload, added } = await syncRecordings({
    previous,
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "talkTalkTa1", title: RSS_TALK, published: "2026-09-16T12:00:00+00:00" })),
      pages: [
        gqlPage([
          event({
            id: "316064602",
            title: MEETUP_VIBE,
            dateTime: "2026-09-15T12:00:00-04:00",
            description: "A completely different description that must not overwrite the hand summary.",
          }),
        ]),
      ],
    }),
  });
  assert.equal(added, 0);
  assert.equal(payload, previous);
  assert.equal(JSON.stringify(payload.recordings[0]), JSON.stringify(HAND));
});

test("an unchanged run returns the previous payload, so the file is byte-identical", async () => {
  const previous = previousOf([HAND], "2026-09-01");
  const { payload, added } = await syncRecordings({
    previous,
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })),
      pages: [gqlPage([event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC })])],
    }),
  });
  assert.equal(added, 0);
  assert.equal(payload, previous);
  assert.equal(JSON.stringify(payload), JSON.stringify(previous));
  assert.equal(payload.checkedAt, "2026-09-01", "checkedAt moves only when recordings change");
});

test("Meetup GraphQL errors fail the run and leave the file untouched", async () => {
  const previous = previousOf([HAND]);
  await assert.rejects(
    () =>
      syncRecordings({
        previous,
        fetchImpl: fetchFor({
          rssBody: rss(entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })),
          pages: [{ errors: [{ message: "upstream exploded" }] }],
        }),
      }),
    /API_BAD_SHAPE/
  );
});

test("an RSS non-200 fails the run and never treats that as no recordings", async () => {
  const previous = previousOf([HAND]);
  await assert.rejects(
    () =>
      syncRecordings({
        previous,
        fetchImpl: fetchFor({
          rssBody: rss(),
          byUrl: {
            [RSS_URL]: async () => response("nope", { status: 500 }),
          },
        }),
      }),
    /FEED_STATUS/
  );
});

test("summary excerpt drops boilerplate, markdown, and the banned words", () => {
  const description = `**Agents need receipts.** That is the whole lesson.

Join the Lunch and Learn Series for more.

[Apply here](https://example.com/form) using the application form.

Free to attend. The video link will be visible after you RSVP.

This hour-long session is a free workshop. Catch the replay tomorrow.

You will leave able to show what the agent did.`;
  const summary = excerptSummary(description);
  assert.match(summary, /Agents need receipts/);
  assert.match(summary, /You will leave able to show what the agent did/);
  assert.doesNotMatch(summary, /Lunch and Learn Series/i);
  assert.doesNotMatch(summary, /application form/i);
  assert.doesNotMatch(summary, /RSVP/i);
  assert.doesNotMatch(summary, /video link/i);
  assert.doesNotMatch(summary, /example.com/);
  assert.doesNotMatch(summary, /\bfree\b/i);
  assert.doesNotMatch(summary, /hour-long/i);
  assert.doesNotMatch(summary, /replay/i);
  assert.ok(summary.length <= 320);
});

test("a match with nothing usable left in the description is unmatched as no_summary", async () => {
  const { payload, unmatched } = await syncRecordings({
    previous: previousOf([]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })),
      pages: [
        gqlPage([
          event({
            id: "316064602",
            title: MEETUP_VIBE,
            dateTime: "2026-09-15T12:00:00-04:00",
            description: "**Free to attend.** The video link will be visible after you RSVP.\n\nThis hour-long replay is free.",
          }),
        ]),
      ],
    }),
  });
  assert.equal(payload.recordings.length, 0);
  assert.deepEqual(unmatched, [{ youtubeId: "1hEOLLkGb2Y", reason: "no_summary" }]);
});

test("eventUrl for a different group than the configured one is rejected", async () => {
  assert.equal(
    normalizeMeetupUrl("https://www.meetup.com/other-group/events/316064602/", "example-conf"),
    null,
  );
  assert.equal(
    normalizeMeetupUrl("https://www.meetup.com/example-conf/events/316064602/", "example-conf"),
    "https://www.meetup.com/example-conf/events/316064602/",
  );
  await assert.rejects(
    () =>
      syncRecordings({
        previous: previousOf([]),
        syncedAt: "2026-09-25T11:00:00.000Z",
        fetchImpl: fetchFor({
          rssBody: rss(entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })),
          pages: [
            gqlPage([
              event({
                id: "316064602",
                title: MEETUP_VIBE,
                dateTime: "2026-09-15T12:00:00-04:00",
                eventUrl: "https://www.meetup.com/other-group/events/316064602/",
                description: VIBE_DESC,
              }),
            ]),
          ],
        }),
      }),
    (err) => {
      assert.equal(err.name, "ContentSyncError");
      assert.equal(err.code, "API_BAD_SHAPE");
      assert.equal(err.details?.field, "eventUrl");
      return true;
    },
  );
});

test("eventUrl is normalised with a trailing slash and rejected when it is not a meetup event", () => {
  assert.equal(
    normalizeMeetupUrl("https://www.meetup.com/example-conf/events/316064602"),
    "https://www.meetup.com/example-conf/events/316064602/"
  );
  assert.equal(normalizeMeetupUrl("https://www.meetup.com/example-conf/events/316064602/"), "https://www.meetup.com/example-conf/events/316064602/");
  assert.equal(
    normalizeMeetupUrl("https://www.meetup.com/acme-events/events/316064602"),
    "https://www.meetup.com/acme-events/events/316064602/"
  );
  assert.equal(normalizeMeetupUrl("https://evil.example/events/316064602/"), null);
  assert.equal(normalizeMeetupUrl("https://www.meetup.com/example-conf/events/not-a-number/"), null);
  assert.equal(normalizeMeetupUrl("https://www.meetup.com/Example-Conf/events/1/"), null);
});

test("a missing trailing slash on eventUrl still matches and is stored with the slash", async () => {
  const { payload } = await syncRecordings({
    previous: previousOf([]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })),
      pages: [
        gqlPage([
          event({
            id: "316064602",
            title: MEETUP_VIBE,
            dateTime: "2026-09-15T12:00:00-04:00",
            eventUrl: "https://www.meetup.com/example-conf/events/316064602",
            description: VIBE_DESC,
          }),
        ]),
      ],
    }),
  });
  assert.equal(payload.recordings[0].meetupUrl, "https://www.meetup.com/example-conf/events/316064602/");
});

test("a video absent from the RSS is never added, even when Meetup has a matching event", async () => {
  const { payload } = await syncRecordings({
    previous: previousOf([]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "talkTalkTa1", title: RSS_TALK, published: "2026-09-16T12:00:00+00:00" })),
      pages: [gqlPage([event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC })])],
    }),
  });
  assert.equal(payload.recordings.some((r) => r.youtubeId === "1hEOLLkGb2Y"), false);
});

test("Meetup pages until done: the oldest-first first page is not treated as the whole past", async () => {
  const { payload } = await syncRecordings({
    previous: previousOf([]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })),
      pages: [
        gqlPage([event({ id: "293560842", title: "AI Goes to College", dateTime: "2023-05-16T19:00:00-04:00", eventType: "PHYSICAL" })], {
          hasNextPage: true,
          endCursor: "cursor-1",
        }),
        gqlPage([event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC })]),
      ],
    }),
  });
  assert.deepEqual(payload.recordings.map((r) => r.youtubeId), ["1hEOLLkGb2Y"]);
});

test("an HTML RSS body fails rather than parsing as zero videos", () => {
  assert.throws(() => parseYoutubeRss("<!doctype html><title>Error</title>"), /FEED_MALFORMED/);
  assert.throws(() => parseYoutubeRss("<feed><entry><title>x</title>"), /FEED_TRUNCATED|FEED_MALFORMED/);
});

test("a workshop Meetup title sets format Workshop; duration and presenter stay null", async () => {
  const { payload } = await syncRecordings({
    previous: previousOf([]),
    syncedAt: "2026-05-21T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "fhn3VzJ7Yno", title: "Vibe Coding a Website (For Non-Technical Users) Workshop", published: "2026-04-22T02:03:27+00:00" })),
      pages: [
        gqlPage([
          event({
            id: "314210555",
            title: "Vibe Coding a Website (For Non-Technical Users) Workshop",
            dateTime: "2026-04-20T12:00:00-04:00",
            description: "From a business idea to a live website. AI agents handle brand discovery and deployment.",
          }),
        ]),
      ],
    }),
  });
  assert.equal(payload.recordings[0].format, "Workshop");
  assert.equal(payload.recordings[0].durationMinutes, null);
  assert.equal(payload.recordings[0].presenter, null);
  assert.equal(payload.recordings[0].source, "sync");
  assert.equal(payload.checkedAt, "2026-05-21");
});

test("existing entries keep their order on a date tie, ahead of a newly synced peer", async () => {
  const existing = { ...HAND, recordedOn: "2026-09-15" };
  const { payload } = await syncRecordings({
    previous: previousOf([existing]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(
        entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" }),
        entry({ id: "bbbbbbbbbbb", title: RSS_TOKENOMICS, published: "2026-09-16T18:00:00+00:00" })
      ),
      pages: [
        gqlPage([
          event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC }),
          event({
            id: "315778583",
            title: MEETUP_TOKENOMICS,
            dateTime: "2026-09-15T12:00:00-04:00",
            description: TOKENOMICS_DESC,
          }),
        ]),
      ],
    }),
  });
  assert.equal(payload.recordings[0].youtubeId, "1hEOLLkGb2Y");
  assert.equal(payload.recordings[1].youtubeId, "bbbbbbbbbbb");
  assert.equal(payload.recordings[0].title, "HAND EDITED TITLE");
});

test("the Meetup request is POST JSON with no credentials, and the RSS URL is the public feed", async () => {
  let meetup;
  let rssUrl;
  await syncRecordings({
    previous: previousOf([HAND]),
    fetchImpl: async (url, init) => {
      if (String(url).includes("videos.xml")) {
        rssUrl = url;
        return response(rss(entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })));
      }
      meetup = { url, init };
      return response(gqlPage([]));
    },
  });
  assert.equal(rssUrl, RSS_URL);
  assert.equal(meetup.url, MEETUP_GQL_URL);
  assert.equal(meetup.init.method, "POST");
  assert.equal(meetup.init.redirect, "manual");
  assert.equal(meetup.init.headers.Authorization, undefined);
  const body = JSON.parse(meetup.init.body);
  assert.equal(body.variables.u, "example-conf");
  assert.match(body.query, /status:PAST/);
  assert.match(body.query, /sort:DESC/);
  assert.match(body.query, /afterDateTime:\$d/);
  assert.equal(body.variables.d, "2026-08-02T00:00:00-04:00");
});

test("no failure path echoes the upstream body", async () => {
  const err = await syncRecordings({
    previous: previousOf([HAND]),
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })),
      pages: [{ errors: [{ message: "upstream exploded with a secret" }] }],
    }),
  }).then(
    () => null,
    (e) => e
  );
  assert.ok(err);
  const text = `${err.message} ${JSON.stringify(err.details)}`;
  assert.equal(text.includes("exploded"), false);
  assert.equal(text.includes("secret"), false);
});

test("balanced entry tags with an unclosed media:group do not commit a partial result", async () => {
  // Entry open/close counts match, and both entries carry videoId, title, and
  // published. The second entry never closes <media:group>. That used to
  // parse as success and return added: 1 for the valid sibling.
  const valid = entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" });
  const broken =
    `<entry><yt:videoId>aaaaaaaaaaa</yt:videoId><title>${RSS_TOKENOMICS}</title>` +
    `<published>2026-09-09T15:48:42+00:00</published><media:group><media:title>Tokenomics</media:title></entry>`;
  const body =
    `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">` +
    `${valid}${broken}</feed>`;
  assert.equal(body.match(/<entry\b/gi).length, body.match(/<\/entry>/gi).length);
  assert.match(broken, /<yt:videoId>aaaaaaaaaaa<\/yt:videoId>/);
  assert.match(broken, /<title>/);
  assert.match(broken, /<published>/);
  const malformed = (err) => {
    assert.equal(err.code, "FEED_MALFORMED");
    assert.equal(err.details?.reason, "mismatch");
    return true;
  };
  assert.throws(() => parseYoutubeRss(body), malformed);
  await assert.rejects(
    () =>
      syncRecordings({
        previous: previousOf([]),
        syncedAt: "2026-09-25T11:00:00.000Z",
        fetchImpl: fetchFor({
          rssBody: body,
          pages: [gqlPage([event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC })])],
        }),
      }),
    malformed
  );
});

test("a trimmed real YouTube channel feed stays well-formed and parses", () => {
  const body = fs.readFileSync(new URL("../fixtures/meetup-recordings/youtube-rss-trimmed.xml", import.meta.url), "utf8");
  const videos = parseYoutubeRss(body);
  assert.equal(videos.length, 1);
  assert.equal(videos[0].youtubeId, "1hEOLLkGb2Y");
  assert.match(videos[0].title, /Vibe Coding, Take Two/);
});

// The fixture title, decoded. CDATA holds this literally; numeric references
// spell the same characters. Each form must match the same way the baseline does.
const VIBE_TEXT = RSS_VIBE.replace(/&amp;/g, "&");
const VIBE_NUMERIC = VIBE_TEXT.replace("&", "&#38;")
  .replace("Vibe", "&#0000000000000000000000000086;ibe")
  .replace("\u2014", "&#x2014;");

function vibeEntry(titleElement) {
  return (
    `<entry><yt:videoId>1hEOLLkGb2Y</yt:videoId>${titleElement}` +
    `<published>2026-09-16T17:29:57+00:00</published></entry>`
  );
}

async function syncVibeTitle(titleElement) {
  const rssBody = rss(vibeEntry(titleElement));
  const parsed = parseYoutubeRss(rssBody);
  const result = await syncRecordings({
    previous: previousOf([]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody,
      pages: [gqlPage([event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC })])],
    }),
  });
  return { parsed, ...result };
}

function assertOneVibeRecording({ parsed, added, payload }) {
  assert.equal(parsed[0].title, VIBE_TEXT);
  assert.equal(added, 1);
  assert.equal(payload.recordings.length, 1);
  assert.equal(payload.recordings[0].youtubeId, "1hEOLLkGb2Y");
  assert.equal(payload.recordings[0].title, "Vibe Coding, Take Two: Drop the Vibes, Ship Production Apps");
}

test("a CDATA fixture title adds one recording", async () => {
  assertOneVibeRecording(await syncVibeTitle(`<title><![CDATA[${VIBE_TEXT}]]></title>`));
});

test("a numeric-reference fixture title, including leading zeros, adds one recording", async () => {
  assert.match(VIBE_NUMERIC, /&#0000000000000000000000000086;/);
  assert.match(VIBE_NUMERIC, /&#x2014;/);
  assertOneVibeRecording(await syncVibeTitle(`<title>${VIBE_NUMERIC}</title>`));
});

test("a fixture title whose start tag quotes a greater-than adds one recording", async () => {
  assertOneVibeRecording(await syncVibeTitle(`<title note="a>b">${RSS_VIBE}</title>`));
});

test("a feed with one valid entry and an unclosed entry fails and adds nothing", async () => {
  const valid = entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" });
  const body = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${valid}<entry><yt:videoId>aaaaaaaaaaa</yt:videoId><title>Cut off</feed>`;
  assert.throws(() => parseYoutubeRss(body), /FEED_MALFORMED/);
  await assert.rejects(
    () =>
      syncRecordings({
        previous: previousOf([]),
        syncedAt: "2026-09-25T11:00:00.000Z",
        fetchImpl: fetchFor({
          rssBody: body,
          pages: [gqlPage([event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC })])],
        }),
      }),
    /FEED_MALFORMED/
  );
  // A complete entry with a bad id is a parse failure too, not a skip beside a valid sibling.
  const mixed = rss(
    entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" }),
    entry({ id: "bad", title: "Broken", published: "2026-09-16T17:29:57+00:00" })
  );
  assert.throws(() => parseYoutubeRss(mixed), /FEED_MALFORMED/);
});

test("meetup pagination and event shape are validated before any match is committed", async () => {
  const rssBody = rss(entry({ id: "1hEOLLkGb2Y", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" }));
  const match = event({ id: "316064602", title: MEETUP_VIBE, dateTime: "2026-09-15T12:00:00-04:00", description: VIBE_DESC });
  const missingFlag = {
    data: { groupByUrlname: { events: { pageInfo: {}, edges: [{ node: match }] } } },
  };
  await assert.rejects(
    () =>
      syncRecordings({
        previous: previousOf([]),
        syncedAt: "2026-09-25T11:00:00.000Z",
        fetchImpl: fetchFor({ rssBody, pages: [missingFlag] }),
      }),
    /API_BAD_SHAPE/
  );

  const wrongType = {
    data: { groupByUrlname: { events: { pageInfo: { hasNextPage: "true", endCursor: "c" }, edges: [{ node: match }] } } },
  };
  await assert.rejects(
    () =>
      syncRecordings({
        previous: previousOf([]),
        syncedAt: "2026-09-25T11:00:00.000Z",
        fetchImpl: fetchFor({ rssBody, pages: [wrongType] }),
      }),
    /API_BAD_SHAPE/
  );

  // A malformed node used to be skipped, so a known-only RSS returned "unchanged".
  const malformedNode = {
    data: {
      groupByUrlname: {
        events: {
          pageInfo: { hasNextPage: false, endCursor: null },
          edges: [{ node: { title: "not an event" } }],
        },
      },
    },
  };
  await assert.rejects(
    () =>
      syncRecordings({
        previous: previousOf([HAND]),
        syncedAt: "2026-09-25T11:00:00.000Z",
        fetchImpl: fetchFor({
          rssBody: rss(entry({ id: HAND.youtubeId, title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })),
          pages: [malformedNode],
        }),
      }),
    /API_BAD_SHAPE/
  );
});

test("repeated tokens do not satisfy the two-token minimum", async () => {
  assert.equal(sharedTokenCount("AI AI", "Lunch and Learn: AI Agents"), 1);
  assert.equal(titleOverlap("AI AI", "Lunch and Learn: AI Agents"), 1);
  const { payload, added, unmatched } = await syncRecordings({
    previous: previousOf([]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: fetchFor({
      rssBody: rss(entry({ id: "aaaaaaaaaaa", title: "AI AI", published: "2026-09-16T12:00:00+00:00" })),
      pages: [
        gqlPage([
          event({
            id: "316064602",
            title: "Lunch and Learn: AI Agents",
            dateTime: "2026-09-15T12:00:00-04:00",
            description: "Agents keep a receipt of every step. That is the whole session.",
          }),
        ]),
      ],
    }),
  });
  assert.equal(added, 0);
  assert.equal(payload.recordings.length, 0);
  assert.deepEqual(unmatched, [{ youtubeId: "aaaaaaaaaaa", reason: "no_match" }]);
});

test("a first sentence longer than the summary limit is cut on a word boundary", () => {
  let sentence = "";
  while (sentence.length < 641) sentence += "alpha ";
  sentence = sentence.slice(0, 641);
  assert.equal(sentence.includes("."), false);
  const summary = excerptSummary(sentence);
  assert.ok(summary);
  assert.ok(summary.length <= 320, `length ${summary?.length}`);
  assert.ok(summary.endsWith("…"));
  assert.equal(/\s…$/.test(summary), false);
  assert.match(summary, /^(alpha )+alpha…$/);
  // No space under the limit: still hard-capped, never returned whole.
  const word = excerptSummary("A".repeat(641));
  assert.ok(word);
  assert.equal(word.length, 320);
  assert.ok(word.endsWith("…"));
  assert.equal(excerptSummary("Exactly short."), "Exactly short.");
  assert.equal(excerptSummary(`Short and done. ${"word ".repeat(80)}`), "Short and done.");
});

test("meetup pagination is capped at two recent pages", async () => {
  assert.equal(MEETUP_MAX_PAGES, 2);
  let meetupCalls = 0;
  const err = await syncRecordings({
    previous: previousOf([HAND]),
    syncedAt: "2026-09-25T11:00:00.000Z",
    fetchImpl: async (url) => {
      if (String(url).includes("videos.xml")) {
        return response(rss(entry({ id: HAND.youtubeId, title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })));
      }
      meetupCalls += 1;
      return response(gqlPage([event({ id: "293560842", title: "Old", dateTime: "2023-05-16T19:00:00-04:00" })], { hasNextPage: true, endCursor: `c${meetupCalls}` }));
    },
  }).then(
    () => null,
    (e) => e
  );
  assert.equal(err?.code, "API_BAD_SHAPE");
  assert.equal(err?.details?.reason, "truncated");
  assert.equal(meetupCalls, 2);
});

test("a missing or malformed meetup group or channel does not fetch", async () => {
  let fetches = 0;
  const fetchImpl = async () => {
    fetches += 1;
    throw new Error("fetch should not run");
  };
  const cases = [
    {},
    { meetupGroup: "", youtubeChannelId: SOURCE.youtubeChannelId },
    { meetupGroup: SOURCE.meetupGroup, youtubeChannelId: "" },
    { meetupGroup: "Example Conf", youtubeChannelId: SOURCE.youtubeChannelId },
    { meetupGroup: SOURCE.meetupGroup, youtubeChannelId: "not-a-channel" },
  ];
  for (const opts of cases) {
    fetches = 0;
    await assert.rejects(
      () => syncRecordingsWithSource({ previous: { recordings: [] }, fetchImpl, ...opts }),
      (err) => {
        assert.equal(err.name, "ContentSyncError");
        assert.equal(err.code, "API_BAD_SHAPE");
        return true;
      }
    );
    assert.equal(fetches, 0);
  }
});

test("the Meetup query uses the caller group, not a built-in slug", async () => {
  let body;
  let rssUrl;
  await syncRecordingsWithSource({
    meetupGroup: "acme-events",
    youtubeChannelId: SOURCE.youtubeChannelId,
    previous: { recordings: [] },
    fetchImpl: async (url, init) => {
      if (String(url).includes("videos.xml")) {
        rssUrl = String(url);
        return response(
          rss(entry({ id: "aaaaaaaaaaa", title: "Example Conf Office Hours", published: "2026-09-16T12:00:00+00:00" }))
        );
      }
      body = JSON.parse(init.body);
      return response(gqlPage([]));
    },
  });
  assert.equal(rssUrl, youtubeRssUrlForChannel(SOURCE.youtubeChannelId));
  assert.equal(body.variables.u, "acme-events");
});

test("the recordings source fails closed when its shared time budget is exceeded", { timeout: 8_000 }, async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-25T11:00:00.000Z"));
  try {
    let meetupCalls = 0;
    const started = Date.now();
    const result = syncRecordings({
      previous: previousOf([HAND]),
      syncedAt: "2026-09-25T11:00:00.000Z",
      budgetMs: 250,
      fetchImpl: (url, init) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            if (String(url).includes("videos.xml")) {
              resolve(response(rss(entry({ id: HAND.youtubeId, title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" }))));
              return;
            }
            meetupCalls += 1;
            resolve(response(gqlPage([event({ id: "293560842", title: "Old", dateTime: "2023-05-16T19:00:00-04:00" })], { hasNextPage: true, endCursor: `c${meetupCalls}` })));
          }, 100);
          init?.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new DOMException("The operation was aborted", "AbortError"));
            },
            { once: true }
          );
        }),
    }).then(
      () => null,
      (e) => e
    );

    await vi.advanceTimersByTimeAsync(250);
    const err = await result;
    assert.equal(err?.code, "SOURCE_BUDGET");
    assert.ok(meetupCalls < 20, `paged ${meetupCalls} times`);
    assert.ok(Date.now() - started < 5_000, "budget overrun must not walk the old page cap");
  } finally {
    vi.useRealTimers();
  }
});

const BUDGET_CLOCK_START = new Date("2026-09-25T11:00:00.000Z").getTime();

function pendingRequest(init, onAbort) {
  let resolveLate;
  const promise = new Promise((resolve, reject) => {
    resolveLate = resolve;
    init?.signal?.addEventListener(
      "abort",
      () => {
        onAbort();
        reject(new DOMException("The operation was aborted", "AbortError"));
      },
      { once: true }
    );
  });
  return { promise, resolveLate };
}

async function settleBudgetBoundary({ source, advanceMs, skewRequestClock = false }) {
  vi.useFakeTimers();
  vi.setSystemTime(BUDGET_CLOCK_START);
  const previous = previousOf([]);
  const before = JSON.stringify(previous);
  let requestSignal;
  let requestAborts = 0;
  let resolveLate;
  try {
    if (source === "rss" && skewRequestClock) {
      const fakeNow = Date.now.bind(Date);
      vi.spyOn(Date, "now")
        .mockImplementationOnce(() => BUDGET_CLOCK_START)
        .mockImplementationOnce(() => BUDGET_CLOCK_START)
        .mockImplementationOnce(() => BUDGET_CLOCK_START + 1)
        .mockImplementation(fakeNow);
    }

    const result = syncRecordings({
      previous,
      syncedAt: "2026-09-25T11:00:00.000Z",
      budgetMs: 250,
      fetchImpl: async (url, init) => {
        if (source === "meetup" && String(url).includes("videos.xml")) {
          return {
            ...response(""),
            text: async () => {
              if (skewRequestClock) vi.setSystemTime(BUDGET_CLOCK_START + 1);
              return rss(entry({ id: "aaaaaaaaaaa", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" }));
            },
          };
        }
        requestSignal = init?.signal;
        const pending = pendingRequest(init, () => {
          requestAborts += 1;
        });
        resolveLate = pending.resolveLate;
        return pending.promise;
      },
    }).then(
      () => null,
      (error) => error
    );

    await vi.advanceTimersByTimeAsync(0);
    assert.ok(requestSignal, `${source} request must start`);
    vi.advanceTimersByTime(advanceMs);
    const error = await result;
    assert.equal(error?.code, "SOURCE_BUDGET");
    assert.equal(requestSignal.aborted, true);
    assert.equal(requestAborts, 1);
    assert.equal(JSON.stringify(previous), before, "a failed sync must not mutate the supplied payload");

    resolveLate?.(response(source === "rss" ? rss() : gqlPage([])));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(error?.code, "SOURCE_BUDGET", "late request settlement must not change the result");
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
}

test("RSS and Meetup failures one millisecond before the shared deadline keep their unreachable codes", async () => {
  for (const source of ["rss", "meetup"]) {
    vi.useFakeTimers();
    vi.setSystemTime(BUDGET_CLOCK_START);
    let rejectRequest;
    let requestSignal;
    try {
      const result = syncRecordings({
        previous: previousOf([]),
        syncedAt: "2026-09-25T11:00:00.000Z",
        budgetMs: 250,
        fetchImpl: async (url, init) => {
          if (source === "meetup" && String(url).includes("videos.xml")) {
            return response(rss(entry({ id: "aaaaaaaaaaa", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })));
          }
          requestSignal = init?.signal;
          return new Promise((_, reject) => {
            rejectRequest = reject;
          });
        },
      }).then(
        () => null,
        (error) => error
      );

      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersByTime(249);
      rejectRequest(new Error("controlled request failure"));
      const error = await result;
      assert.equal(error?.code, source === "rss" ? "FEED_UNREACHABLE" : "API_UNREACHABLE");
      assert.equal(requestSignal?.aborted, false);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }
});

test("a Meetup response-body failure one millisecond before the deadline stays API unreachable", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(BUDGET_CLOCK_START);
  let rejectBody;
  let bodySignal;
  try {
    const result = syncRecordings({
      previous: previousOf([]),
      syncedAt: "2026-09-25T11:00:00.000Z",
      budgetMs: 250,
      fetchImpl: async (url, init) => {
        if (String(url).includes("videos.xml")) {
          return response(rss(entry({ id: "aaaaaaaaaaa", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })));
        }
        bodySignal = init?.signal;
        return {
          ...response(""),
          text: () =>
            new Promise((_, reject) => {
              rejectBody = reject;
            }),
        };
      },
    }).then(
      () => null,
      (error) => error
    );

    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(249);
    rejectBody(new Error("controlled body failure"));
    const error = await result;
    assert.equal(error?.code, "API_UNREACHABLE");
    assert.equal(bodySignal?.aborted, false);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

test("the ordinary Meetup request timeout remains API unreachable within the shared budget", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(BUDGET_CLOCK_START);
  let requestSignal;
  try {
    const result = syncRecordings({
      previous: previousOf([]),
      syncedAt: "2026-09-25T11:00:00.000Z",
      fetchImpl: async (url, init) => {
        if (String(url).includes("videos.xml")) {
          return response(rss(entry({ id: "aaaaaaaaaaa", title: RSS_VIBE, published: "2026-09-16T17:29:57+00:00" })));
        }
        requestSignal = init?.signal;
        return new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted", "AbortError")), { once: true });
        });
      },
    }).then(
      () => null,
      (error) => error
    );

    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(15_000);
    const error = await result;
    assert.equal(error?.code, "API_UNREACHABLE");
    assert.equal(requestSignal?.aborted, true);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

test("RSS and Meetup clamped requests reject as source budget at and just after the deadline", async () => {
  for (const source of ["rss", "meetup"]) {
    await settleBudgetBoundary({ source, advanceMs: 250 });
    await settleBudgetBoundary({ source, advanceMs: 251 });
  }
});

test("a clamped request timeout stays source budget when its rejection beats the deadline clock read", async () => {
  for (const source of ["rss", "meetup"]) {
    await settleBudgetBoundary({ source, advanceMs: 249, skewRequestClock: true });
  }
});
