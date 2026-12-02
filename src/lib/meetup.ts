/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Sync public Meetup events from the unauthenticated group iCal feed at
 * https://www.meetup.com/<group>/events/ical/ through syncMeetupEvents. Gate Pro OAuth GraphQL
 * membership and attendance calls on MEETUP_ACCESS_TOKEN, skip network access when absent, never
 * log the token, and leave RSVP ingestion and event publishing outside this integration.
 */
import { configuredPublicOrigin } from "@/lib/speaker-share";
import { createLogger } from "@/lib/logger";
import { prisma } from "./db";
import { backfillHostedMeetupHistory } from "./meetup-history";
import {
  MEETUP_GROUP_SLUG_ENV,
  meetupGroupUrl,
  meetupIcalUrl,
  optionalMeetupGroupSlug,
} from "./meetup-shared";

const log = createLogger("lib-meetup");

/**
 * This deployment's Meetup group, read from `MEETUP_GROUP_SLUG` at import on
 * the server. Empty strings when unconfigured or malformed: an empty string
 * is not a configured group, and importing never throws. Callers that need a
 * group call `requireMeetupGroupSlug(process.env.MEETUP_GROUP_SLUG)`.
 */
export const MEETUP_GROUP_SLUG = optionalMeetupGroupSlug(
  process.env[MEETUP_GROUP_SLUG_ENV],
);
export const MEETUP_GROUP_URL = MEETUP_GROUP_SLUG
  ? meetupGroupUrl(MEETUP_GROUP_SLUG)
  : "";
export const MEETUP_ICAL_URL = MEETUP_GROUP_SLUG
  ? meetupIcalUrl(MEETUP_GROUP_SLUG)
  : "";

/** Meetup Pro GraphQL endpoint (post-2025 `gql-ext`). */
const MEETUP_GQL_URL = "https://api.meetup.com/gql-ext";

/** Env var holding the OAuth bearer access token (deployment secret). */
const MEETUP_ACCESS_TOKEN_ENV = "MEETUP_ACCESS_TOKEN";

type EnvSource = Readonly<Record<string, string | undefined>>;

/** Outbound contact comes only from the install's explicit public origin. */
function meetupUserAgent(env: EnvSource = process.env): string {
  const origin = configuredPublicOrigin(env.NEXT_PUBLIC_APP_URL);
  return `Mozilla/5.0 (compatible; ConferenceOS/1.0${origin ? `; +${origin}` : ""})`;
}

const PLACEHOLDER_PATTERN =
  /(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i;

export type MeetupProConnectionStatus = "connected" | "not_configured";

export function resolveMeetupAccessToken(
  env: EnvSource = process.env
): string | null {
  const token = env[MEETUP_ACCESS_TOKEN_ENV]?.trim() ?? "";
  if (!token) return null;
  if (PLACEHOLDER_PATTERN.test(token)) return null;
  return token;
}

/** True when a non-placeholder MEETUP_ACCESS_TOKEN is set. */
export function isMeetupProConfigured(env: EnvSource = process.env): boolean {
  return resolveMeetupAccessToken(env) !== null;
}

/** Passive env status for ops UIs — never includes the token. */
export function getMeetupProEnvStatus(
  env: EnvSource = process.env
): MeetupProConnectionStatus {
  return isMeetupProConfigured(env) ? "connected" : "not_configured";
}

export type MeetupGqlResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: "not_configured" | "http_error" | "graphql_error" | "parse_error"; message?: string };

export type MeetupGroupMember = {
  memberId: string;
  name: string | null;
  email: string | null;
  profileUrl: string | null;
};

export type MeetupMemberAttendance = {
  memberId: string;
  attendedCount: number;
  /** Meetup event ids the member attended (may be empty when only a count is available). */
  eventIds: string[];
};

/**
 * Build a public Meetup member profile URL from a member id.
 * Meetup uses `/members/<id>/` for profile pages.
 */
export function meetupMemberProfileUrl(memberId: string): string {
  const id = memberId.trim();
  return `https://www.meetup.com/members/${encodeURIComponent(id)}/`;
}

/**
 * Parse an explicit user-provided Meetup profile URL into a member id.
 * Accepts:
 *   https://www.meetup.com/members/12345678/
 *   https://meetup.com/members/12345678
 * Returns null when the URL is not a Meetup member profile.
 */
export function parseMeetupProfileUrl(
  raw: string | null | undefined
): { memberId: string; profileUrl: string } | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "meetup.com") return null;
  const m = url.pathname.match(/\/members\/(\d+)\/?/i);
  if (!m?.[1]) return null;
  const memberId = m[1];
  return { memberId, profileUrl: meetupMemberProfileUrl(memberId) };
}

type FetchLike = typeof fetch;

/**
 * Low-level Meetup GraphQL POST. Returns not_configured without network
 * when the access token is missing. Never logs the token.
 */
export async function meetupGraphql<T = unknown>(
  query: string,
  variables: Record<string, unknown> = {},
  options: {
    env?: EnvSource;
    fetchImpl?: FetchLike;
  } = {}
): Promise<MeetupGqlResult<T>> {
  const token = resolveMeetupAccessToken(options.env ?? process.env);
  if (!token) {
    return { ok: false, reason: "not_configured" };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(MEETUP_GQL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": meetupUserAgent(options.env ?? process.env),
      },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    });
  } catch (err) {
    return {
      ok: false,
      reason: "http_error",
      message: err instanceof Error ? err.message : "Meetup GraphQL network error",
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      reason: "http_error",
      message: `Meetup GraphQL HTTP ${res.status}`,
    };
  }

  let body: { data?: T; errors?: Array<{ message?: string }> };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    return { ok: false, reason: "parse_error", message: "Invalid JSON from Meetup" };
  }

  if (body.errors?.length) {
    const msg = body.errors
      .map((e) => e.message)
      .filter(Boolean)
      .join("; ");
    return {
      ok: false,
      reason: "graphql_error",
      message: msg || "Meetup GraphQL error",
    };
  }

  if (body.data == null) {
    return { ok: false, reason: "parse_error", message: "Empty Meetup GraphQL data" };
  }

  return { ok: true, data: body.data };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function asString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && !Number.isNaN(Number(value))) {
    return Number(value);
  }
  return null;
}

function memberFromNode(node: unknown): MeetupGroupMember | null {
  const rec = asRecord(node);
  if (!rec) return null;

  // Membership edge may nest under `member`, or the node may be the member.
  const memberRec = asRecord(rec.member) ?? rec;
  const memberId =
    asString(memberRec.id) ??
    asString(memberRec.memberId) ??
    asString(rec.memberId);
  if (!memberId) return null;

  const name = asString(memberRec.name) ?? asString(rec.name);
  const email =
    asString(memberRec.email)?.toLowerCase() ??
    asString(rec.email)?.toLowerCase() ??
    null;
  const profileUrl =
    asString(memberRec.memberUrl) ??
    asString(memberRec.profileUrl) ??
    asString(memberRec.link) ??
    meetupMemberProfileUrl(memberId);

  return { memberId, name, email, profileUrl };
}

/**
 * Fetch group memberships (paginated) via Meetup Pro GraphQL.
 * Email is available to organizer-scoped Pro tokens for matching.
 * Degrades to not_configured when MEETUP_ACCESS_TOKEN is unset.
 */
export async function fetchGroupMembers(
  options: {
    groupUrlname?: string;
    env?: EnvSource;
    fetchImpl?: FetchLike;
    pageSize?: number;
    maxPages?: number;
  } = {}
): Promise<MeetupGqlResult<MeetupGroupMember[]>> {
  const groupUrlname = options.groupUrlname ?? MEETUP_GROUP_SLUG;
  const pageSize = Math.min(Math.max(options.pageSize ?? 50, 1), 100);
  const maxPages = Math.min(Math.max(options.maxPages ?? 40, 1), 100);

  const query = `
    query GroupMemberships($urlname: String!, $first: Int!, $after: String) {
      groupByUrlname(urlname: $urlname) {
        id
        urlname
        memberships(input: { first: $first, after: $after }) {
          pageInfo {
            hasNextPage
            endCursor
          }
          edges {
            node {
              id
              member {
                id
                name
                email
              }
            }
          }
        }
      }
    }
  `;

  type MembershipsConnection = {
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
    edges?: Array<{ node?: unknown }>;
  };
  type MembershipsPage = {
    groupByUrlname?: {
      memberships?: MembershipsConnection;
    };
  };

  const members: MeetupGroupMember[] = [];
  let after: string | null = null;

  for (let page = 0; page < maxPages; page += 1) {
    const result: MeetupGqlResult<MembershipsPage> = await meetupGraphql<MembershipsPage>(
      query,
      { urlname: groupUrlname, first: pageSize, after },
      { env: options.env, fetchImpl: options.fetchImpl }
    );

    if (!result.ok) return result;

    const memberships: MembershipsConnection | undefined =
      result.data.groupByUrlname?.memberships;
    const edges = memberships?.edges ?? [];
    for (const edge of edges) {
      const member = memberFromNode(edge?.node);
      if (member) members.push(member);
    }

    const hasNext = memberships?.pageInfo?.hasNextPage === true;
    const endCursor: string | null = memberships?.pageInfo?.endCursor ?? null;
    if (!hasNext || !endCursor) break;
    after = endCursor;
  }

  return { ok: true, data: members };
}

/**
 * Find a group member by email (case-insensitive). Returns null when
 * unconfigured, on API failure, or when no match is found.
 */
export async function findGroupMemberByEmail(
  email: string,
  options: {
    groupUrlname?: string;
    env?: EnvSource;
    fetchImpl?: FetchLike;
    members?: MeetupGroupMember[];
  } = {}
): Promise<MeetupGroupMember | null> {
  const needle = email.trim().toLowerCase();
  if (!needle) return null;

  let list = options.members;
  if (!list) {
    const result = await fetchGroupMembers({
      groupUrlname: options.groupUrlname,
      env: options.env,
      fetchImpl: options.fetchImpl,
    });
    if (!result.ok) return null;
    list = result.data;
  }

  return list.find((m) => m.email && m.email.toLowerCase() === needle) ?? null;
}

/**
 * Import meetups-attended for a Meetup member in the configured group.
 * Prefers past RSVPs / memberEvents for the group; falls back to totalCount.
 */
export async function fetchMemberAttendance(
  memberId: string,
  options: {
    groupUrlname?: string;
    env?: EnvSource;
    fetchImpl?: FetchLike;
  } = {}
): Promise<MeetupGqlResult<MeetupMemberAttendance>> {
  const id = memberId.trim();
  if (!id) {
    return { ok: false, reason: "parse_error", message: "memberId required" };
  }
  const groupUrlname = options.groupUrlname ?? MEETUP_GROUP_SLUG;

  // Prefer memberEvents filtered to past for this member; filter to group in-process.
  const query = `
    query MemberAttendance($memberId: ID!, $first: Int!) {
      member(id: $memberId) {
        id
        memberEvents(input: { first: $first, filter: { status: PAST } }) {
          totalCount
          edges {
            node {
              id
              title
              group {
                urlname
              }
            }
          }
        }
        rsvps(input: { first: $first }) {
          totalCount
          edges {
            node {
              id
              status
              event {
                id
                group {
                  urlname
                }
              }
            }
          }
        }
      }
    }
  `;

  const result = await meetupGraphql<{
    member?: {
      id?: string;
      memberEvents?: {
        totalCount?: number;
        edges?: Array<{
          node?: {
            id?: string;
            group?: { urlname?: string };
          };
        }>;
      };
      rsvps?: {
        totalCount?: number;
        edges?: Array<{
          node?: {
            id?: string;
            status?: string;
            event?: {
              id?: string;
              group?: { urlname?: string };
            };
          };
        }>;
      };
    };
  }>(query, { memberId: id, first: 100 }, {
    env: options.env,
    fetchImpl: options.fetchImpl,
  });

  if (!result.ok) return result;

  const member = result.data.member;
  if (!member) {
    return {
      ok: false,
      reason: "parse_error",
      message: "Member not found",
    };
  }

  const eventIds = new Set<string>();
  const groupLower = groupUrlname.toLowerCase();

  for (const edge of member.memberEvents?.edges ?? []) {
    const node = edge?.node;
    const urlname = node?.group?.urlname?.toLowerCase();
    const eventId = asString(node?.id);
    if (eventId && (!urlname || urlname === groupLower)) {
      eventIds.add(eventId);
    }
  }

  for (const edge of member.rsvps?.edges ?? []) {
    const node = edge?.node;
    const status = (node?.status ?? "").toUpperCase();
    // Count attended / yes / attended-like statuses when present.
    if (status && !["YES", "ATTENDED", "ATTENDING", "GOING"].includes(status)) {
      continue;
    }
    const urlname = node?.event?.group?.urlname?.toLowerCase();
    const eventId = asString(node?.event?.id) ?? asString(node?.id);
    if (eventId && (!urlname || urlname === groupLower)) {
      eventIds.add(eventId);
    }
  }

  let attendedCount = eventIds.size;
  if (attendedCount === 0) {
    const total =
      asNumber(member.memberEvents?.totalCount) ??
      asNumber(member.rsvps?.totalCount) ??
      0;
    attendedCount = Math.max(0, Math.floor(total));
  }

  return {
    ok: true,
    data: {
      memberId: id,
      attendedCount,
      eventIds: [...eventIds],
    },
  };
}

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
async function fetchMeetupIcs(url: string = MEETUP_ICAL_URL): Promise<string> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": meetupUserAgent(),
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
async function fetchUpcomingMeetupEvents(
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
  /** Count hosted history rows inserted in this run; return zero after backfill completes. */
  backfilled: number;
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
  // Past events we hosted aren't in the iCal feed, so every sync also inserts
  // any missing ones from the reviewed history. Create-only and idempotent.
  const backfilled = await backfillHostedMeetupHistory(prisma);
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
    backfilled,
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
    log.error("Failed to load community meetups for display", err);
    return [];
  }
}
