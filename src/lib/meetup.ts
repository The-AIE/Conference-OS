/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Meetup.com integration (Workstream D). Meetup's GraphQL API requires a
 * Meetup Pro subscription Mark does not have, so this integrates via the
 * group's public, unauthenticated iCal feed instead (verified working,
 * no auth/API key required). See spike notes in the Workstream D ticket.
 *
 * Feed: https://www.meetup.com/<group>/events/ical/
 * We parse VEVENT blocks and upsert MeetupEvent rows keyed on the iCal
 * UID (mapped to MeetupEvent.meetupId). This is an unofficial feed and
 * could change/break without notice — callers must treat failures here
 * as non-fatal (see syncMeetupEvents callers).
 */
import { prisma } from "./db";

export const MEETUP_GROUP_SLUG = "all-things-ai-live";
export const MEETUP_ICAL_URL = `https://www.meetup.com/${MEETUP_GROUP_SLUG}/events/ical/`;
export const MEETUP_GROUP_URL = `https://www.meetup.com/${MEETUP_GROUP_SLUG}/`;

export interface ParsedMeetupEvent {
  meetupId: string;
  title: string;
  dateTime: Date;
  endDateTime: Date | null;
  location: string | null;
  url: string;
  description: string | null;
}

type IcsField = { params: Record<string, string>; value: string };
type IcsFieldMap = Record<string, IcsField>;

/** Un-escape ICS TEXT values (RFC 5545 §3.3.11). */
function unescapeIcsText(value: string): string {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

/**
 * Converts a wall-clock time in an IANA timezone to a UTC Date using the
 * runtime's ICU data (Node ships full-icu by default) — no extra tz
 * dependency needed. Standard trick: format the same instant in both the
 * target zone and UTC, diff the two, and apply the diff as an offset.
 */
function zonedTimeToUtc(
  y: number,
  moIdx: number,
  d: number,
  hh: number,
  mi: number,
  ss: number,
  timeZone: string
): Date {
  const asUTC = new Date(Date.UTC(y, moIdx, d, hh, mi, ss));
  const tzString = asUTC.toLocaleString("en-US", { timeZone });
  const utcString = asUTC.toLocaleString("en-US", { timeZone: "UTC" });
  const offset = new Date(utcString).getTime() - new Date(tzString).getTime();
  return new Date(asUTC.getTime() + offset);
}

/** Parses an ICS DATE or DATE-TIME value (RFC 5545 §3.3.4/§3.3.5). */
function icsDateToUtc(value: string, params: Record<string, string>): Date {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?(Z)?$/);
  if (!m) throw new Error(`Unparseable ICS date: ${value}`);
  const [, y, mo, d, hh = "00", mi = "00", ss = "00", z] = m;
  const yy = Number(y);
  const moIdx = Number(mo) - 1;
  const dd = Number(d);
  const hhN = Number(hh);
  const miN = Number(mi);
  const ssN = Number(ss);
  if (z === "Z") return new Date(Date.UTC(yy, moIdx, dd, hhN, miN, ssN));
  const tzid = params.TZID;
  if (!tzid) return new Date(Date.UTC(yy, moIdx, dd, hhN, miN, ssN));
  return zonedTimeToUtc(yy, moIdx, dd, hhN, miN, ssN, tzid);
}

/** Parses one "KEY;PARAM=VAL:value" ICS content line (already unfolded). */
function parseIcsLine(line: string): { key: string; field: IcsField } | null {
  const idx = line.indexOf(":");
  if (idx === -1) return null;
  const left = line.slice(0, idx);
  const rawValue = line.slice(idx + 1);
  const [key, ...paramParts] = left.split(";");
  const params: Record<string, string> = {};
  for (const p of paramParts) {
    const eq = p.indexOf("=");
    if (eq === -1) continue;
    params[p.slice(0, eq)] = p.slice(eq + 1);
  }
  return { key: key.toUpperCase(), field: { params, value: unescapeIcsText(rawValue) } };
}

function mapVEvent(fields: IcsFieldMap): ParsedMeetupEvent | null {
  const uid = fields.UID?.value;
  const summary = fields.SUMMARY?.value;
  const dtstart = fields.DTSTART;
  if (!uid || !summary || !dtstart) return null;

  let dateTime: Date;
  try {
    dateTime = icsDateToUtc(dtstart.value, dtstart.params);
  } catch {
    return null;
  }

  let endDateTime: Date | null = null;
  if (fields.DTEND) {
    try {
      endDateTime = icsDateToUtc(fields.DTEND.value, fields.DTEND.params);
    } catch {
      endDateTime = null;
    }
  }

  return {
    meetupId: uid,
    title: summary,
    dateTime,
    endDateTime,
    location: fields.LOCATION?.value || null,
    url: fields.URL?.value || MEETUP_GROUP_URL,
    description: fields.DESCRIPTION?.value || null,
  };
}

/**
 * Parses raw iCal text into events. Pure function, no I/O — unit tested
 * directly against fixture text.
 */
export function parseIcsEvents(ics: string): ParsedMeetupEvent[] {
  const unfolded = ics.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  const lines = unfolded.split("\n");
  const events: ParsedMeetupEvent[] = [];
  let current: IcsFieldMap | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "BEGIN:VEVENT") {
      current = {};
      continue;
    }
    if (line === "END:VEVENT") {
      if (current) {
        const parsed = mapVEvent(current);
        if (parsed) events.push(parsed);
      }
      current = null;
      continue;
    }
    if (!current || !line) continue;
    const parsedLine = parseIcsLine(line);
    if (parsedLine) current[parsedLine.key] = parsedLine.field;
  }

  return events;
}

/**
 * Fetches the group's public iCal feed. Meetup sometimes 403s requests
 * without a normal browser-ish User-Agent, so we set one explicitly.
 */
export async function fetchMeetupIcs(url: string = MEETUP_ICAL_URL): Promise<string> {
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (compatible; ConferenceOS/1.0; +https://conference-os-vercel.vercel.app)",
      Accept: "text/calendar",
    },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Meetup iCal fetch failed: ${res.status} ${res.statusText}`);
  }
  return res.text();
}

/** Fetches and parses the feed, returning only events that haven't started yet. */
export async function fetchUpcomingMeetupEvents(
  url: string = MEETUP_ICAL_URL
): Promise<ParsedMeetupEvent[]> {
  const ics = await fetchMeetupIcs(url);
  const events = parseIcsEvents(ics);
  const now = new Date();
  return events
    .filter((e) => e.dateTime >= now)
    .sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime());
}

export interface MeetupSyncResult {
  upserted: number;
  total: number;
  events: Array<{ meetupId: string; title: string; dateTime: string }>;
}

/**
 * Fetches upcoming events from the group's iCal feed and upserts
 * MeetupEvent rows keyed on meetupId (the iCal UID). Shared by the
 * /api/meetup/sync route and the Inngest daily-sync function — never
 * called directly from a page render (see fetchDisplayMeetupEvents).
 */
export async function syncMeetupEvents(
  icalUrl: string = MEETUP_ICAL_URL
): Promise<MeetupSyncResult> {
  const events = await fetchUpcomingMeetupEvents(icalUrl);
  const now = new Date();

  for (const e of events) {
    await prisma.meetupEvent.upsert({
      where: { meetupId: e.meetupId },
      create: {
        meetupId: e.meetupId,
        title: e.title,
        dateTime: e.dateTime,
        location: e.location,
        url: e.url,
        description: e.description,
        syncedAt: now,
      },
      update: {
        title: e.title,
        dateTime: e.dateTime,
        location: e.location,
        url: e.url,
        description: e.description,
        syncedAt: now,
      },
    });
  }

  return {
    upserted: events.length,
    total: events.length,
    events: events.map((e) => ({
      meetupId: e.meetupId,
      title: e.title,
      dateTime: e.dateTime.toISOString(),
    })),
  };
}

/**
 * Reads upcoming MeetupEvent rows for public display (events page). Never
 * throws — a broken/unreachable feed or DB hiccup must not break the
 * events page, so failures resolve to an empty list.
 */
export async function fetchDisplayMeetupEvents(limit = 6) {
  try {
    return await prisma.meetupEvent.findMany({
      where: { dateTime: { gte: new Date() } },
      orderBy: { dateTime: "asc" },
      take: limit,
    });
  } catch (err) {
    console.error("Failed to load community meetups for display", err);
    return [];
  }
}
