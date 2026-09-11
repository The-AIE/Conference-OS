#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * extract-meetup-history.mjs
 *
 * Regenerates prisma/seed-data/meetup-history.json: every PAST event of the
 * All Things AI (Live) Meetup group, from Meetup's public GraphQL API
 * (gql-ext, no token needed for a public group's past events).
 *
 * Classification is a human decision and is never inferred here. Each entry
 * carries `hostedBy`:
 *   - "all-things-ai": All Things AI hosts, presents, or co-hosts it under its
 *     own name. Only these rows are backfilled into MeetupEvent.
 *   - "partner": another organization hosts it and we promote it, or
 *     registration happens on their system. Kept for the record, never
 *     backfilled, and excluded from anything that counts our events.
 *   - "unreviewed": new since the last extraction. Not backfilled until a
 *     person sets one of the two values above.
 * A re-run keeps `hostedBy` and `note` for every meetupId already in the file.
 *
 *   node scripts/extract-meetup-history.mjs          # print a summary only
 *   node scripts/extract-meetup-history.mjs --write  # rewrite the JSON file
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./lib/is-main.mjs";

export const MEETUP_HISTORY_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "prisma",
  "seed-data",
  "meetup-history.json",
);
const GROUP_URLNAME = "all-things-ai-live";
const GQL_URL = "https://api.meetup.com/gql-ext";
const QUERY = `query($after: String) { groupByUrlname(urlname: "${GROUP_URLNAME}") { events(status: PAST, first: 50, after: $after) { totalCount pageInfo { hasNextPage endCursor } edges { node { id title dateTime eventUrl eventType venues { name city } rsvps { totalCount } } } } } }`;

/** Meetup's iCal UID for an event id; the daily sync keys MeetupEvent on it. */
export function meetupIdFor(eventId) {
  return `event_${eventId}@meetup.com`;
}

/** Map one GraphQL event node to a history entry (unclassified). */
export function toHistoryEntry(node) {
  const venue = Array.isArray(node.venues) ? node.venues[0] : null;
  const place = [venue?.name, venue?.city].filter((part) => typeof part === "string" && part.trim()).join(", ");
  return {
    meetupId: meetupIdFor(node.id),
    title: String(node.title).trim(),
    dateTime: new Date(node.dateTime).toISOString(),
    location: node.eventType === "ONLINE" ? "Online" : place || null,
    url: node.eventUrl,
    rsvpCount: Number.isInteger(node.rsvps?.totalCount) ? node.rsvps.totalCount : 0,
    hostedBy: "unreviewed",
    note: null,
  };
}

/** Keep human classification for known ids; new ids arrive unreviewed. */
export function mergeHistory(existingEvents, fetchedEntries) {
  const known = new Map(existingEvents.map((entry) => [entry.meetupId, entry]));
  return fetchedEntries
    .map((entry) => {
      const previous = known.get(entry.meetupId);
      return previous ? { ...entry, hostedBy: previous.hostedBy, note: previous.note } : entry;
    })
    .sort((a, b) => a.dateTime.localeCompare(b.dateTime) || a.meetupId.localeCompare(b.meetupId));
}

/** One event per line keeps the committed file reviewable in a diff. */
export function serializeHistory(doc) {
  const { events, ...header } = doc;
  const head = JSON.stringify(header, null, 2).replace(/\n}$/, "");
  const body = events.map((entry) => `    ${JSON.stringify(entry)}`).join(",\n");
  return `${head},\n  "events": [\n${body}\n  ]\n}\n`;
}

async function fetchPastEvents() {
  const nodes = [];
  let after = null;
  for (;;) {
    const res = await fetch(GQL_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: QUERY, variables: { after } }),
    });
    if (!res.ok) throw new Error(`Meetup GraphQL HTTP ${res.status}`);
    const json = await res.json();
    if (json.errors?.length) throw new Error(`Meetup GraphQL error: ${json.errors[0].message}`);
    const connection = json.data?.groupByUrlname?.events;
    if (!connection) throw new Error("Meetup GraphQL returned no events connection");
    nodes.push(...connection.edges.map((edge) => edge.node));
    if (!connection.pageInfo.hasNextPage) {
      if (nodes.length !== connection.totalCount) {
        throw new Error(`fetched ${nodes.length} events but Meetup reports ${connection.totalCount}`);
      }
      return nodes;
    }
    after = connection.pageInfo.endCursor;
  }
}

async function main() {
  const existing = existsSync(MEETUP_HISTORY_PATH)
    ? JSON.parse(readFileSync(MEETUP_HISTORY_PATH, "utf8")).events
    : [];
  const events = mergeHistory(existing, (await fetchPastEvents()).map(toHistoryEntry));
  const counts = events.reduce((acc, entry) => ({ ...acc, [entry.hostedBy]: (acc[entry.hostedBy] ?? 0) + 1 }), {});
  console.log(`past events: ${events.length}`, counts);
  if (!process.argv.includes("--write")) return;
  const doc = {
    source: `Meetup gql-ext groupByUrlname("${GROUP_URLNAME}") events(status: PAST)`,
    rule: 'hostedBy "all-things-ai" = All Things AI hosts, presents, or co-hosts it under its own name; "partner" = another organization hosts it and we promote it, or registration is on their system.',
    events,
  };
  writeFileSync(MEETUP_HISTORY_PATH, serializeHistory(doc));
  console.log(`wrote ${path.relative(process.cwd(), MEETUP_HISTORY_PATH)}`);
}

if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
