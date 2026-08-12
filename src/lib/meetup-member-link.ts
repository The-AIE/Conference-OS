/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Lightweight Meetup.com ↔ ConferenceOS member link (#279).
 *
 * Storage: Clerk `privateMetadata.meetupLink` — **no Prisma schema**.
 * Consent: never expose a Meetup profile without an explicit user basis
 * (user-provided profile URL and/or displayConsent).
 *
 * Matching: email (Pro GraphQL memberships) or explicit Meetup profile URL.
 * Attendance → karma: `meetup_member` (one-time) + `meetup_attendance`
 * (idempotent per Meetup event id / synthetic slot).
 */

import { createClerkClient } from "@clerk/backend";
import { isClerkConfigured } from "@/lib/auth";
import {
  fetchGroupMembers,
  fetchMemberAttendance,
  findGroupMemberByEmail,
  isMeetupProConfigured,
  meetupMemberProfileUrl,
  parseMeetupProfileUrl,
  type MeetupGroupMember,
} from "@/lib/meetup";
import { tryAwardKarma } from "@/lib/karma";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  MEETUP_ATTENDANCE_KARMA_KEY,
  MEETUP_MEMBER_KARMA_KEY,
} from "@/lib/meetup-shared";

const log = createLogger("meetup-member-link");

export const MEETUP_LINK_META_KEY = "meetupLink" as const;

/**
 * Karma activity keys for Meetup (seeded in DEFAULT_KARMA_ACTIVITIES).
 * Re-exported for existing callers of this module - the canonical
 * definition moved to meetup-shared.ts (#1066 review fix) so a client
 * component needing just the key string doesn't pull in this file's
 * server-only imports (prisma, @clerk/backend, @/lib/auth).
 */
export { MEETUP_ATTENDANCE_KARMA_KEY, MEETUP_MEMBER_KARMA_KEY };

export type MeetupLinkBasis = "user_provided" | "email_match";

export type MeetupLinkState = {
  v: 1;
  /** Meetup member id when known. */
  memberId: string | null;
  /** Canonical profile URL — only surface when displayConsent is true. */
  profileUrl: string | null;
  /** User opted in to link + show Meetup on their COS profile. */
  displayConsent: boolean;
  /** How the link was established. */
  linkBasis: MeetupLinkBasis | null;
  /** Last verified group membership (null = not yet checked). */
  isGroupMember: boolean | null;
  /** Imported meetups-attended count. */
  meetupsAttended: number | null;
  /** Meetup event ids used for attendance karma idempotency (capped). */
  attendedEventIds: string[];
  linkedAt: string | null;
  lastSyncedAt: string | null;
};

export type MeetupLinkPublicView = {
  /** Whether Pro GraphQL is configured (never secrets). */
  proConfigured: boolean;
  displayConsent: boolean;
  /** User-entered / stored profile URL field (may be empty). */
  profileUrlInput: string;
  /** Safe-to-show membership badge + external link (consent + basis). */
  showOnProfile: boolean;
  isGroupMember: boolean | null;
  profileUrl: string | null;
  meetupsAttended: number | null;
  linkBasis: MeetupLinkBasis | null;
  lastSyncedAt: string | null;
  memberId: string | null;
};

export type MeetupLinkUpdateInput = {
  /** Explicit Meetup profile URL (optional). Empty string clears. */
  profileUrl?: string | null;
  /** Consent to link membership and show it on the profile. */
  displayConsent: boolean;
};

const emptyLink = (): MeetupLinkState => ({
  v: 1,
  memberId: null,
  profileUrl: null,
  displayConsent: false,
  linkBasis: null,
  isGroupMember: null,
  meetupsAttended: null,
  attendedEventIds: [],
  linkedAt: null,
  lastSyncedAt: null,
});

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/** Parse stored privateMetadata.meetupLink into a typed state. */
export function parseMeetupLinkState(raw: unknown): MeetupLinkState {
  const base = emptyLink();
  const rec = asRecord(raw);
  if (!rec) return base;

  const attendedRaw = rec.attendedEventIds;
  const attendedEventIds = Array.isArray(attendedRaw)
    ? attendedRaw
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim())
        .slice(0, 100)
    : [];

  const linkBasis =
    rec.linkBasis === "user_provided" || rec.linkBasis === "email_match"
      ? rec.linkBasis
      : null;

  return {
    v: 1,
    memberId:
      typeof rec.memberId === "string" && rec.memberId.trim()
        ? rec.memberId.trim()
        : null,
    profileUrl:
      typeof rec.profileUrl === "string" && rec.profileUrl.trim()
        ? rec.profileUrl.trim()
        : null,
    displayConsent: rec.displayConsent === true,
    linkBasis,
    isGroupMember:
      typeof rec.isGroupMember === "boolean" ? rec.isGroupMember : null,
    meetupsAttended:
      typeof rec.meetupsAttended === "number" &&
      Number.isFinite(rec.meetupsAttended) &&
      rec.meetupsAttended >= 0
        ? Math.floor(rec.meetupsAttended)
        : null,
    attendedEventIds,
    linkedAt:
      typeof rec.linkedAt === "string" && rec.linkedAt.trim()
        ? rec.linkedAt.trim()
        : null,
    lastSyncedAt:
      typeof rec.lastSyncedAt === "string" && rec.lastSyncedAt.trim()
        ? rec.lastSyncedAt.trim()
        : null,
  };
}

/**
 * Consent-aware public view. Never returns a profile URL unless the user
 * gave displayConsent and we have a link basis (URL or email match).
 */
export function toMeetupLinkPublicView(
  state: MeetupLinkState,
  proConfigured = isMeetupProConfigured()
): MeetupLinkPublicView {
  const hasBasis =
    state.linkBasis === "user_provided" || state.linkBasis === "email_match";
  const showOnProfile =
    state.displayConsent === true &&
    hasBasis &&
    (state.isGroupMember === true || Boolean(state.memberId));

  return {
    proConfigured,
    displayConsent: state.displayConsent,
    profileUrlInput: state.profileUrl ?? "",
    showOnProfile,
    isGroupMember: state.isGroupMember,
    profileUrl: showOnProfile ? state.profileUrl : null,
    meetupsAttended: showOnProfile ? state.meetupsAttended : null,
    linkBasis: state.linkBasis,
    lastSyncedAt: state.lastSyncedAt,
    memberId: showOnProfile ? state.memberId : null,
  };
}

function clerkClient() {
  return createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY!,
  });
}

export async function readMeetupLinkForUser(
  clerkUserId: string
): Promise<MeetupLinkState> {
  if (!isClerkConfigured || !clerkUserId) return emptyLink();
  try {
    const user = await clerkClient().users.getUser(clerkUserId);
    const meta = asRecord(user.privateMetadata);
    return parseMeetupLinkState(meta?.[MEETUP_LINK_META_KEY]);
  } catch (err) {
    log.warn("meetup_link_read_failed", {
      scope: "meetup-member-link",
      clerkUserId,
      error: err instanceof Error ? err.message : "unknown",
    });
    return emptyLink();
  }
}

export async function writeMeetupLinkForUser(
  clerkUserId: string,
  state: MeetupLinkState
): Promise<MeetupLinkState> {
  if (!isClerkConfigured) {
    throw new Error("Clerk is not configured");
  }
  await clerkClient().users.updateUserMetadata(clerkUserId, {
    privateMetadata: {
      [MEETUP_LINK_META_KEY]: state,
    },
  });
  return state;
}

/**
 * Apply a user-initiated link update: consent + optional profile URL.
 * When Pro is configured, attempts membership verification and attendance
 * import. Always persists consent/basis even when Pro is offline.
 */
export async function updateUserMeetupLink(
  clerkUserId: string,
  input: MeetupLinkUpdateInput,
  options: {
    email?: string | null;
    env?: Readonly<Record<string, string | undefined>>;
    fetchImpl?: typeof fetch;
    members?: MeetupGroupMember[];
  } = {}
): Promise<{ state: MeetupLinkState; view: MeetupLinkPublicView }> {
  const previous = await readMeetupLinkForUser(clerkUserId);
  const now = new Date().toISOString();
  const displayConsent = input.displayConsent === true;

  let state: MeetupLinkState = {
    ...previous,
    displayConsent,
  };

  // Clear link when consent withdrawn and no URL kept.
  const rawUrl =
    input.profileUrl === undefined
      ? previous.profileUrl
      : input.profileUrl?.trim() || null;

  if (!displayConsent && !rawUrl) {
    state = {
      ...emptyLink(),
      displayConsent: false,
      lastSyncedAt: now,
    };
    await writeMeetupLinkForUser(clerkUserId, state);
    return {
      state,
      view: toMeetupLinkPublicView(state, isMeetupProConfigured(options.env)),
    };
  }

  const parsed = parseMeetupProfileUrl(rawUrl);
  if (rawUrl && !parsed) {
    throw new Error(
      "Meetup profile URL must look like https://www.meetup.com/members/12345678/"
    );
  }

  if (parsed) {
    state = {
      ...state,
      memberId: parsed.memberId,
      profileUrl: parsed.profileUrl,
      linkBasis: "user_provided",
      linkedAt: previous.linkedAt ?? now,
      displayConsent: true, // explicit URL is a link basis + display intent
    };
  } else if (!displayConsent) {
    // Consent off and no valid URL → clear display fields but keep history minimal.
    state = {
      ...emptyLink(),
      displayConsent: false,
      lastSyncedAt: now,
    };
    await writeMeetupLinkForUser(clerkUserId, state);
    return {
      state,
      view: toMeetupLinkPublicView(state, isMeetupProConfigured(options.env)),
    };
  } else {
    // Consent on, no URL — try email match when Pro is configured.
    state.profileUrl = null;
    if (!state.linkBasis || state.linkBasis === "email_match") {
      state.linkBasis = "email_match";
    }
    state.linkedAt = previous.linkedAt ?? now;
  }

  // Without consent and only user_provided URL already handled above as consent true.
  if (!state.displayConsent) {
    state.displayConsent = Boolean(parsed);
  }

  state = await refreshMeetupLinkState(clerkUserId, state, {
    email: options.email,
    env: options.env,
    fetchImpl: options.fetchImpl,
    members: options.members,
  });

  await writeMeetupLinkForUser(clerkUserId, state);
  await awardMeetupKarmaForState(clerkUserId, state, {
    proConfigured: isMeetupProConfigured(options.env),
  });

  return {
    state,
    view: toMeetupLinkPublicView(state, isMeetupProConfigured(options.env)),
  };
}

/**
 * Re-verify membership + import attendance for an existing link state.
 * Does not write to Clerk — caller persists.
 */
export async function refreshMeetupLinkState(
  clerkUserId: string,
  state: MeetupLinkState,
  options: {
    email?: string | null;
    env?: Readonly<Record<string, string | undefined>>;
    fetchImpl?: typeof fetch;
    members?: MeetupGroupMember[];
  } = {}
): Promise<MeetupLinkState> {
  const now = new Date().toISOString();
  const next: MeetupLinkState = { ...state, lastSyncedAt: now };

  if (!next.displayConsent && !next.memberId) {
    return next;
  }

  if (!isMeetupProConfigured(options.env)) {
    // Offline / Pro unconfigured: keep a user-supplied profile URL for
    // display only. Never assert membership and never invent attendance —
    // karma must not be awardable from self-reported member ids (adversarial
    // residual after #825).
    if (next.memberId && next.linkBasis === "user_provided") {
      next.profileUrl =
        next.profileUrl ?? meetupMemberProfileUrl(next.memberId);
    }
    next.isGroupMember = null;
    return next;
  }

  let members = options.members;
  if (!members) {
    const fetched = await fetchGroupMembers({
      env: options.env,
      fetchImpl: options.fetchImpl,
    });
    if (fetched.ok) {
      members = fetched.data;
    } else {
      log.warn("meetup_members_fetch_failed", {
        scope: "meetup-member-link",
        reason: fetched.reason,
        message: fetched.message ?? null,
        clerkUserId,
      });
    }
  }

  // Resolve member id via email when missing.
  if (!next.memberId && options.email && next.displayConsent) {
    const match = await findGroupMemberByEmail(options.email, {
      env: options.env,
      fetchImpl: options.fetchImpl,
      members,
    });
    if (match) {
      next.memberId = match.memberId;
      next.profileUrl = match.profileUrl ?? meetupMemberProfileUrl(match.memberId);
      next.linkBasis = next.linkBasis ?? "email_match";
      next.isGroupMember = true;
      next.linkedAt = next.linkedAt ?? now;
    } else {
      next.isGroupMember = false;
    }
  }

  // Verify membership when we have a member id + membership list.
  if (next.memberId && members) {
    const found = members.find((m) => m.memberId === next.memberId);
    next.isGroupMember = Boolean(found);
    if (found?.profileUrl) {
      next.profileUrl = found.profileUrl;
    } else if (!next.profileUrl) {
      next.profileUrl = meetupMemberProfileUrl(next.memberId);
    }
  } else if (next.memberId && !members) {
    // Could not load members — keep prior isGroupMember, ensure profile URL.
    next.profileUrl = next.profileUrl ?? meetupMemberProfileUrl(next.memberId);
  }

  // Attendance import.
  if (next.memberId) {
    const attendance = await fetchMemberAttendance(next.memberId, {
      env: options.env,
      fetchImpl: options.fetchImpl,
    });
    if (attendance.ok) {
      const eventIds = attendance.data.eventIds;
      next.meetupsAttended = Math.max(
        attendance.data.attendedCount,
        eventIds.length
      );
      // Merge + cap real event ids only (no synthetic count:N slots — those
      // were a karma-gaming vector when the API returns a bare count).
      const merged = new Set([...(next.attendedEventIds ?? []), ...eventIds]);
      next.attendedEventIds = [...merged]
        .filter((id) => id.length > 0 && !id.startsWith("count:"))
        .slice(0, 100);
    }
  }

  return next;
}

/**
 * Award meetup_member (one-time) + meetup_attendance (per event id) from state.
 * Idempotent via karma one-time rules and ledger metadata.meetupEventId.
 *
 * **No awards when Meetup Pro is unconfigured** — self-reported profile URLs
 * must not mint karma (adversarial residual after #825).
 */
export async function awardMeetupKarmaForState(
  clerkUserId: string,
  state: MeetupLinkState,
  options: { proConfigured: boolean } = { proConfigured: true }
): Promise<{ memberAwarded: boolean; attendanceAwards: number }> {
  let memberAwarded = false;
  let attendanceAwards = 0;

  if (!options.proConfigured) {
    return { memberAwarded, attendanceAwards };
  }

  // Membership award only after Pro-side verification (isGroupMember true).
  if (state.isGroupMember === true && state.memberId) {
    const result = await tryAwardKarma(clerkUserId, MEETUP_MEMBER_KARMA_KEY, {
      metadata: {
        source: "meetup_link",
        meetupMemberId: state.memberId,
      },
    });
    memberAwarded = result?.awarded === true;
  }

  const eventIds = (state.attendedEventIds ?? []).filter(
    (id) => id.length > 0 && !id.startsWith("count:")
  );
  if (eventIds.length === 0) {
    return { memberAwarded, attendanceAwards };
  }

  // Load existing attendance awards for this user (bounded).
  let existing: Array<{ metadata: unknown }> = [];
  try {
    existing = await prisma.karmaLedgerEntry.findMany({
      where: {
        clerkUserId,
        activityKey: MEETUP_ATTENDANCE_KARMA_KEY,
      },
      select: { metadata: true },
      take: 500,
    });
  } catch (err) {
    log.warn("meetup_attendance_ledger_read_failed", {
      scope: "meetup-member-link",
      error: err instanceof Error ? err.message : "unknown",
    });
    return { memberAwarded, attendanceAwards };
  }

  const already = new Set<string>();
  for (const row of existing) {
    const meta = asRecord(row.metadata);
    const id = typeof meta?.meetupEventId === "string" ? meta.meetupEventId : null;
    if (id) already.add(id);
  }

  for (const eventId of eventIds) {
    if (already.has(eventId)) continue;
    const result = await tryAwardKarma(clerkUserId, MEETUP_ATTENDANCE_KARMA_KEY, {
      metadata: {
        source: "meetup_sync",
        meetupEventId: eventId,
        meetupMemberId: state.memberId,
      },
    });
    if (result?.awarded === true) {
      attendanceAwards += 1;
      already.add(eventId);
    }
  }

  return { memberAwarded, attendanceAwards };
}

export type MeetupMemberSyncResult = {
  proConfigured: boolean;
  considered: number;
  refreshed: number;
  skipped: number;
  errored: number;
  memberKarma: number;
  attendanceKarma: number;
};

/**
 * Idempotent scheduled sync: paginate Clerk users with a meetup link and
 * refresh membership + attendance + karma. No-op when Pro unconfigured
 * (still rewrites lastSyncedAt only when Pro is up).
 */
export async function syncLinkedMeetupMembers(
  options: {
    env?: Readonly<Record<string, string | undefined>>;
    fetchImpl?: typeof fetch;
    maxUsers?: number;
  } = {}
): Promise<MeetupMemberSyncResult> {
  const result: MeetupMemberSyncResult = {
    proConfigured: isMeetupProConfigured(options.env),
    considered: 0,
    refreshed: 0,
    skipped: 0,
    errored: 0,
    memberKarma: 0,
    attendanceKarma: 0,
  };

  if (!isClerkConfigured) {
    return result;
  }

  let members: MeetupGroupMember[] | undefined;
  if (result.proConfigured) {
    const fetched = await fetchGroupMembers({
      env: options.env,
      fetchImpl: options.fetchImpl,
    });
    if (fetched.ok) members = fetched.data;
  }

  const clerk = clerkClient();
  const maxUsers = Math.min(Math.max(options.maxUsers ?? 500, 1), 2000);
  let offset = 0;
  const limit = 100;

  while (result.considered < maxUsers) {
    const pageLimit = Math.min(limit, maxUsers - result.considered);
    let data: Awaited<ReturnType<typeof clerk.users.getUserList>>["data"];
    try {
      const page = await clerk.users.getUserList({
        limit: pageLimit,
        offset,
        orderBy: "-created_at",
      });
      data = page.data;
    } catch (err) {
      log.warn("meetup_sync_user_list_failed", {
        scope: "meetup-member-link",
        error: err instanceof Error ? err.message : "unknown",
      });
      result.errored += 1;
      break;
    }

    if (data.length === 0) break;

    for (const user of data) {
      result.considered += 1;
      const meta = asRecord(user.privateMetadata);
      const state = parseMeetupLinkState(meta?.[MEETUP_LINK_META_KEY]);

      // Only sync users who have opted in or already have a link basis.
      if (!state.displayConsent && !state.memberId) {
        result.skipped += 1;
        continue;
      }

      try {
        const primary = user.emailAddresses.find(
          (e) => e.id === user.primaryEmailAddressId
        );
        const email =
          primary?.verification?.status === "verified"
            ? primary.emailAddress
            : user.emailAddresses[0]?.emailAddress ?? null;

        const refreshed = await refreshMeetupLinkState(user.id, state, {
          email,
          env: options.env,
          fetchImpl: options.fetchImpl,
          members,
        });
        await writeMeetupLinkForUser(user.id, refreshed);
        const awards = await awardMeetupKarmaForState(user.id, refreshed, {
          proConfigured: result.proConfigured,
        });
        if (awards.memberAwarded) result.memberKarma += 1;
        result.attendanceKarma += awards.attendanceAwards;
        result.refreshed += 1;
      } catch (err) {
        result.errored += 1;
        log.warn("meetup_sync_user_failed", {
          scope: "meetup-member-link",
          clerkUserId: user.id,
          error: err instanceof Error ? err.message : "unknown",
        });
      }
    }

    if (data.length < pageLimit) break;
    offset += data.length;
  }

  log.info("meetup_member_sync_complete", {
    scope: "meetup-member-link",
    ...result,
  });

  return result;
}
