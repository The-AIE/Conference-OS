/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it, vi } from "vitest";

import {
  assertRecording,
  createMissingRecordingEvents,
  isMeetupRecordingsSyncEnabled,
  MEETUP_RECORDINGS_LOCK_KEY,
  MEETUP_RECORDINGS_SEED,
  recordingEventCreateData,
  recordingEventSlug,
  recordingStart,
  syncMeetupRecordings,
  type MeetupRecording,
} from "@/lib/meetup-recordings";
import { normalizeMeetupUrl } from "@/lib/meetup-recordings/source/recordings.mjs";

// ─── In-memory stand-in for the Prisma surface the sync touches ───
//
// Models what the real database gives the sync: creates happen only inside
// $transaction and become visible to other callers on commit (all or
// nothing), and pg_advisory_xact_lock serializes transactions until commit
// or rollback. Every read/write yields to the event loop so overlapping runs
// genuinely interleave.

type StoredEvent = ReturnType<typeof recordingEventCreateData> & { id: string };
type CreateData = ReturnType<typeof recordingEventCreateData>;

function fakeDb(
  initial: StoredEvent[] = [],
  {
    honorLock = true,
    failOnCreate,
  }: { honorLock?: boolean; failOnCreate?: (data: CreateData, index: number) => boolean } = {},
) {
  const events: StoredEvent[] = [...initial];
  const writes = { create: 0 };
  const lockSql: string[] = [];
  let lockTail: Promise<void> = Promise.resolve();
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const forbidden = { update: vi.fn(), upsert: vi.fn(), delete: vi.fn() };
  let attempted = 0;

  function delegates(pending: StoredEvent[] | null) {
    const visible = () => [...events, ...(pending ?? [])];
    return {
      virtualSession: {
        findMany: vi.fn(
          async ({ where }: { where: { youtubeVideoId: { in?: string[]; not?: null } } }) => {
            await tick();
            const rows = visible().flatMap((e) =>
              e.sessions.create.map((sess) => ({
                youtubeVideoId: sess.virtualSession.create.youtubeVideoId,
                session: { event: { websiteUrl: e.websiteUrl, startDate: e.startDate } },
              })),
            );
            const ids = where.youtubeVideoId.in;
            return ids ? rows.filter((r) => ids.includes(r.youtubeVideoId)) : rows;
          },
        ),
      },
      event: {
        findUnique: vi.fn(async ({ where }: { where: { slug: string } }) => {
          await tick();
          return visible().find((e) => e.slug === where.slug) ? { id: "x" } : null;
        }),
        create: vi.fn(async ({ data }: { data: CreateData }) => {
          if (!pending) throw new Error("create outside a transaction");
          await tick();
          if (failOnCreate?.(data, attempted++)) throw new Error("db write failed");
          const row = { ...data, id: `evt-${visible().length + 1}` };
          pending.push(row);
          return row;
        }),
        ...forbidden,
      },
    };
  }

  const db = {
    ...delegates(null),
    $executeRaw: vi.fn(async () => 0),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const pending: StoredEvent[] = [];
      let release = () => {};
      const tx = {
        ...delegates(pending),
        $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const sql = strings.join("?");
          lockSql.push(sql);
          if (honorLock && sql.includes("pg_advisory_xact_lock")) {
            const previous = lockTail;
            lockTail = new Promise<void>((resolve) => {
              release = resolve;
            });
            await previous;
          }
          return 0;
        }),
      };
      try {
        const result = await fn(tx);
        events.push(...pending); // commit
        writes.create += pending.length;
        return result;
      } finally {
        release(); // commit or rollback releases the xact lock
      }
    }),
  };
  return { db: db as never, events, writes, lockSql, raw: { ...db, event: { ...db.event, ...forbidden } } };
}

/** Shipped seed. Empty is a reviewed list, not a parse failure. */
const SHIPPED = MEETUP_RECORDINGS_SEED;

const RECORDINGS_SOURCE = {
  meetupGroup: "example-conf",
  youtubeChannelId: "UCexampleconfchannelidx1",
} as const;

/** Local stand-in for a deployment's reviewed rows. Not the file the product ships. */
const FIXTURES: MeetupRecording[] = [
  {
    youtubeId: "ExConfVid01",
    title: "Ship a Small App",
    format: "Lunch and learn",
    recordedOn: "2026-09-15",
    durationMinutes: 74,
    presenter: { name: "Alex Example", affiliation: "Acme" },
    summary: "A walkthrough of shipping a small app for Example Conf attendees.",
    meetupUrl: "https://www.meetup.com/example-conf/events/316064602/",
  },
  {
    youtubeId: "ExConfWork1",
    title: "Prompt Library Workshop",
    format: "Workshop",
    recordedOn: "2026-01-06",
    durationMinutes: 90,
    presenter: { name: "Sam Example", affiliation: "Acme" },
    summary: "A hands-on workshop for building a shared prompt library.",
    meetupUrl: "https://www.meetup.com/example-conf/events/316064603/",
    materials: { label: "Notes", url: "https://example.org/workshop-notes" },
  },
  {
    youtubeId: "ExConfNoSpk",
    title: "Community Check-in",
    format: "Lunch and learn",
    recordedOn: "2026-03-03",
    durationMinutes: null,
    presenter: null,
    summary: "An open check-in with no named presenter.",
    meetupUrl: "https://www.meetup.com/example-conf/events/316064604/",
  },
];

describe("seed list", () => {
  it("ships an empty reviewed list", () => {
    expect(SHIPPED).toEqual([]);
  });

  it("still rejects a malformed row when the shipped list is empty", () => {
    expect(() => assertRecording({ ...FIXTURES[0], summary: " " }, 0)).toThrow();
    expect(() => assertRecording({ ...FIXTURES[0], youtubeId: "short" }, 0)).toThrow();
  });
});

describe("recordingEventCreateData", () => {
  const talk = FIXTURES[0];
  const workshop = FIXTURES[1];

  it("models a recording as a COMPLETED virtual event with the YouTube thumbnail", () => {
    const data = recordingEventCreateData(talk, "slug");
    expect(data).toMatchObject({
      name: "Ship a Small App",
      status: "COMPLETED",
      scheduleStatus: "PUBLISHED",
      visibility: "PUBLIC",
      eventType: "VIRTUAL",
      eventFormat: "VIRTUAL",
      bannerUrl: "https://i.ytimg.com/vi/ExConfVid01/hqdefault.jpg",
      websiteUrl: "https://www.meetup.com/example-conf/events/316064602/",
      description: talk.summary,
    });
    const session = data.sessions.create[0];
    expect(session).toMatchObject({
      speakerName: "Alex Example",
      speakerCompany: "Acme",
      recordingUrl: "https://www.youtube.com/watch?v=ExConfVid01",
      isPublished: true,
      sessionType: "TALK",
      tags: ["Lunch and learn"],
    });
    expect(session.virtualSession.create).toMatchObject({
      provider: "YOUTUBE_LIVE",
      youtubeVideoId: "ExConfVid01",
      status: "ENDED",
    });
    // 74 minutes long, starting noon Eastern.
    expect(data.endDate.getTime() - data.startDate.getTime()).toBe(74 * 60_000);
  });

  it("starts at noon America/New_York across DST and maps workshops and materials", () => {
    expect(recordingStart("2026-09-15").toISOString()).toBe("2026-09-15T16:00:00.000Z");
    expect(recordingStart("2026-01-06").toISOString()).toBe("2026-01-06T17:00:00.000Z");
    const data = recordingEventCreateData(workshop, "slug");
    expect(data.sessions.create[0].sessionType).toBe("WORKSHOP");
    expect(data.sessions.create[0].slidesUrl).toBe("https://example.org/workshop-notes");
  });

  it("leaves the speaker empty when the presenter is unknown", () => {
    const noPresenter = FIXTURES.find((r) => r.presenter === null)!;
    const session = recordingEventCreateData(noPresenter, "slug").sessions.create[0];
    expect(session.speakerName).toBeNull();
    expect(session.speakerCompany).toBeNull();
  });

  it("builds readable, date-suffixed slugs", () => {
    expect(recordingEventSlug(talk)).toBe("ship-a-small-app-2026-09-15");
  });
});

describe("assertRecording", () => {
  const good = FIXTURES[0];
  it.each([
    ["youtubeId", { ...good, youtubeId: "short" }],
    ["recordedOn", { ...good, recordedOn: "Sep 15" }],
    ["meetupUrl", { ...good, meetupUrl: "https://evil.example/events/1/" }],
    ["summary", { ...good, summary: " " }],
    ["format", { ...good, format: "Keynote" }],
  ])("rejects a bad %s instead of skipping it", (_field, row) => {
    expect(() => assertRecording(row, 0)).toThrow();
  });

  it("accepts any well-formed meetup group and rejects a non-numeric event id", () => {
    expect(normalizeMeetupUrl("https://www.meetup.com/acme-events/events/42")).toBe(
      "https://www.meetup.com/acme-events/events/42/",
    );
    expect(normalizeMeetupUrl("https://www.meetup.com/example-conf/events/1/")).toBe(
      "https://www.meetup.com/example-conf/events/1/",
    );
    expect(normalizeMeetupUrl("https://evil.example/meetup/events/1/")).toBeNull();
    expect(normalizeMeetupUrl("https://www.meetup.com/example-conf/events/not-a-number/")).toBeNull();
    expect(() =>
      assertRecording(
        { ...good, meetupUrl: "https://www.meetup.com/example-conf/events/not-a-number/" },
        0,
      ),
    ).toThrow();
    expect(() => assertRecording({ ...good, meetupUrl: "https://www.meetup.com/acme-events/events/42" }, 0)).not.toThrow();
  });
});

describe("createMissingRecordingEvents (idempotent, add-only)", () => {
  it("creates every seed row once; a second run writes nothing", async () => {
    const { db, events, writes } = fakeDb();
    const first = await createMissingRecordingEvents(FIXTURES, { db });
    expect(first.created).toHaveLength(FIXTURES.length);
    expect(events).toHaveLength(FIXTURES.length);

    const second = await createMissingRecordingEvents(FIXTURES, { db });
    expect(second.created).toHaveLength(0);
    expect(second.existing).toHaveLength(FIXTURES.length);
    expect(writes.create).toBe(FIXTURES.length);
  });

  it("never rewrites an existing event: hand edits win", async () => {
    const { db, events, raw } = fakeDb();
    await createMissingRecordingEvents(FIXTURES.slice(0, 1), { db });
    events[0].name = "Organizer edited title";
    await createMissingRecordingEvents(
      [{ ...FIXTURES[0], title: "Upstream renamed it", summary: "Upstream rewrote it" }],
      { db },
    );
    expect(events).toHaveLength(1);
    expect(events[0].name).toBe("Organizer edited title");
    expect(raw.event.update).not.toHaveBeenCalled();
    expect(raw.event.upsert).not.toHaveBeenCalled();
    expect(raw.event.delete).not.toHaveBeenCalled();
  });

  it("dry-run plans the same slugs and writes nothing", async () => {
    const { db, events } = fakeDb();
    const plan = await createMissingRecordingEvents(FIXTURES, { db, dryRun: true });
    expect(plan.created.map((c) => c.slug)).toEqual(FIXTURES.map((r) => recordingEventSlug(r)));
    expect(events).toHaveLength(0);
  });

  it("falls back to a youtubeId-suffixed slug when the readable one is taken", async () => {
    const { db } = fakeDb();
    const a: MeetupRecording = { ...FIXTURES[0] };
    const b: MeetupRecording = { ...FIXTURES[0], youtubeId: "abcdefghijk" };
    const result = await createMissingRecordingEvents([a, b], { db });
    expect(result.created.map((c) => c.slug)).toEqual([
      recordingEventSlug(a),
      `${recordingEventSlug(a)}-abcdefghijk`,
    ]);
  });
});

// ─── End to end through the vendored matcher, with a fake network ───

const rss = (...entries: string[]) =>
  `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">${entries.join("")}</feed>`;
const entry = (id: string, title: string, published: string) =>
  `<entry><yt:videoId>${id}</yt:videoId><title>${title}</title><published>${published}</published></entry>`;

const NEW_ID = "NewVideo123";
const TALK_ID = "talkTalkTa1";
const FEED = rss(
  entry(NEW_ID, "Lunch &amp; Learn: Prompt Libraries for Small Teams", "2026-09-24T18:00:00+00:00"),
  entry(TALK_ID, "Agents Don't Ship Themselves | Darko Mesaros | AWS", "2026-09-23T18:00:00+00:00"),
  entry("ExConfVid01", "Lunch &amp; Learn: Ship a Small App", "2026-09-16T18:00:00+00:00"),
);
const MEETUP = {
  data: {
    groupByUrlname: {
      events: {
        pageInfo: { hasNextPage: false, endCursor: null },
        edges: [
          {
            node: {
              id: "316100001",
              title: "Lunch and Learn: Prompt Libraries for Small Teams",
              dateTime: "2026-09-22T12:00:00-04:00",
              eventType: "ONLINE",
              eventUrl: "https://www.meetup.com/example-conf/events/316100001/",
              description:
                "Build a shared prompt library your whole team can use. We cover naming, versioning and review.\n\n**Free to attend.** RSVP for the link.",
            },
          },
        ],
      },
    },
  },
};

function response(body: string, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(), text: async () => body };
}

function fakeFetch({ rssStatus = 200, meetupStatus = 200 } = {}) {
  return vi.fn(async (url: string) => {
    if (url.includes("videos.xml")) return response(FEED, rssStatus);
    if (url.includes("gql2")) return response(JSON.stringify(MEETUP), meetupStatus);
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
}

function runSync(opts: {
  db: ReturnType<typeof fakeDb>["db"];
  fetchImpl?: typeof fetch;
  dryRun?: boolean;
}) {
  return syncMeetupRecordings({
    seedRecordings: FIXTURES,
    ...RECORDINGS_SOURCE,
    ...opts,
  });
}

describe("syncMeetupRecordings", () => {
  it("backfills the seed, adds the new matched video, and leaves the talk out", async () => {
    const { db, events } = fakeDb();
    const result = await runSync({ db, fetchImpl: fakeFetch() });
    expect(result.backfilled).toHaveLength(FIXTURES.length);
    expect(result.added.map((a) => a.youtubeId)).toEqual([NEW_ID]);
    expect(result.added[0].slug).toBe("prompt-libraries-for-small-teams-2026-09-22");
    expect(result.unmatched).toEqual([{ youtubeId: TALK_ID, reason: "no_match" }]);
    expect(events).toHaveLength(FIXTURES.length + 1);
    const added = events.find((e) => e.slug === result.added[0].slug)!;
    expect(added.bannerUrl).toBe(`https://i.ytimg.com/vi/${NEW_ID}/hqdefault.jpg`);
    expect(added.eventType).toBe("VIRTUAL");
    expect(added.sessions.create[0].speakerName).toBeNull();
  });

  it("is idempotent: the second run adds nothing", async () => {
    const { db, events, writes } = fakeDb();
    await runSync({ db, fetchImpl: fakeFetch() });
    const again = await runSync({ db, fetchImpl: fakeFetch() });
    expect(again.backfilled).toHaveLength(0);
    expect(again.added).toHaveLength(0);
    expect(events).toHaveLength(FIXTURES.length + 1);
    expect(writes.create).toBe(FIXTURES.length + 1);
  });

  it("dry-run reports the full plan and writes nothing", async () => {
    const { db, events } = fakeDb();
    const plan = await runSync({ db, fetchImpl: fakeFetch(), dryRun: true });
    expect(plan.dryRun).toBe(true);
    expect(plan.backfilled).toHaveLength(FIXTURES.length);
    expect(plan.added.map((a) => a.youtubeId)).toEqual([NEW_ID]);
    expect(events).toHaveLength(0);
  });

  it.each([
    ["an RSS non-200", { rssStatus: 500 }],
    ["a Meetup non-200", { meetupStatus: 503 }],
  ])(
    "%s fails the run and writes nothing, not even the missing seed rows",
    async (_label, opts) => {
      const { db, events, raw } = fakeDb(); // every seed row is missing
      await expect(runSync({ db, fetchImpl: fakeFetch(opts) })).rejects.toMatchObject({
        name: "ContentSyncError",
      });
      expect(events).toHaveLength(0);
      expect(raw.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a missing group", { meetupGroup: "", youtubeChannelId: RECORDINGS_SOURCE.youtubeChannelId }],
    ["a missing channel", { meetupGroup: RECORDINGS_SOURCE.meetupGroup, youtubeChannelId: "" }],
    ["a malformed group", { meetupGroup: "Example Conf", youtubeChannelId: RECORDINGS_SOURCE.youtubeChannelId }],
    ["a malformed channel", { meetupGroup: RECORDINGS_SOURCE.meetupGroup, youtubeChannelId: "not-a-channel" }],
  ])("%s fails before any fetch or write", async (_label, source) => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("fetch should not run");
    }) as unknown as typeof fetch;
    const { db, events, raw } = fakeDb();
    await expect(
      syncMeetupRecordings({
        db,
        fetchImpl,
        seedRecordings: FIXTURES,
        ...source,
      }),
    ).rejects.toMatchObject({ name: "ContentSyncError", code: "API_BAD_SHAPE" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(events).toHaveLength(0);
    expect(raw.$transaction).not.toHaveBeenCalled();
  });

  it("a write failure part-way through rolls back every event from that run", async () => {
    const { db, events } = fakeDb([], { failOnCreate: (_data, index) => index === 1 });
    await expect(runSync({ db, fetchImpl: fakeFetch() })).rejects.toThrow("db write failed");
    expect(events).toHaveLength(0);
  });

  it("writes seed + matches in one transaction under the advisory lock", async () => {
    const { db, raw, lockSql } = fakeDb();
    await runSync({ db, fetchImpl: fakeFetch() });
    expect(raw.$transaction).toHaveBeenCalledTimes(1);
    expect(lockSql).toEqual([`SELECT pg_advisory_xact_lock(${MEETUP_RECORDINGS_LOCK_KEY})`]);
  });

  it("two overlapping runs create exactly one event per video", async () => {
    const { db, events } = fakeDb();
    const [a, b] = await Promise.all([
      runSync({ db, fetchImpl: fakeFetch() }),
      runSync({ db, fetchImpl: fakeFetch() }),
    ]);
    expect(events).toHaveLength(FIXTURES.length + 1);
    const ids = events.map((e) => e.sessions.create[0].virtualSession.create.youtubeVideoId);
    expect(new Set(ids).size).toBe(FIXTURES.length + 1);
    const created = [a, b].map((r) => r.backfilled.length + r.added.length).sort();
    expect(created).toEqual([0, FIXTURES.length + 1]);
  });

  it("non-vacuity: without the lock the same overlap would duplicate", async () => {
    const { db, events } = fakeDb([], { honorLock: false });
    await Promise.all([
      runSync({ db, fetchImpl: fakeFetch() }),
      runSync({ db, fetchImpl: fakeFetch() }),
    ]);
    expect(events.length).toBeGreaterThan(FIXTURES.length + 1);
  });

});

describe("isMeetupRecordingsSyncEnabled", () => {
  it("is off unless the deployment opts in", () => {
    expect(isMeetupRecordingsSyncEnabled({})).toBe(false);
    expect(isMeetupRecordingsSyncEnabled({ MEETUP_RECORDINGS_SYNC_ENABLED: "0" })).toBe(false);
    expect(isMeetupRecordingsSyncEnabled({ MEETUP_RECORDINGS_SYNC_ENABLED: "1" })).toBe(true);
    expect(isMeetupRecordingsSyncEnabled({ MEETUP_RECORDINGS_SYNC_ENABLED: "true" })).toBe(true);
  });
});
