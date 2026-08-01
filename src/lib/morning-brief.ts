/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Role-aware morning brief (#68 / B27) — pure helpers + event constants.
 *
 * Per-role content assembly, quiet-hour / day-window checks, and email/SMS
 * body builders. Side-effectful load + send live in morning-brief-data.ts
 * and morning-brief-dispatch.ts; Inngest cron/fan-out in inngest/morning-brief.ts.
 *
 * CommPreference: morning briefs map to channel × event_updates (logistics).
 * No schema — assembled from Registration, SessionSignup, CfpSubmission,
 * EventSponsor, VolunteerSignup, Vendor, BugReport, Broadcast, etc.
 */

/** Inngest cron id / function id prefix. */
export const MORNING_BRIEF_CRON_ID = 'morning-brief-cron' as const;

/** Inngest event: send one recipient's morning brief. */
export const MORNING_BRIEF_RECIPIENT =
  'morning-brief/recipient.send' as const;

/** Default local hour (event timezone) to fire morning sends. */
export const DEFAULT_MORNING_BRIEF_LOCAL_HOUR = 7;

/** Env key for local hour override (0–23). */
export const MORNING_BRIEF_HOUR_ENV = 'MORNING_BRIEF_LOCAL_HOUR';

/** Quiet-hours window: no sends outside [start, end) local hour. */
export const DEFAULT_QUIET_HOURS = { startHour: 21, endHour: 7 } as const;

export const MORNING_BRIEF_ROLES = [
  'organizer',
  'reviewer',
  'speaker',
  'sponsor',
  'volunteer',
  'vendor',
  'attendee',
] as const;

export type MorningBriefRole = (typeof MORNING_BRIEF_ROLES)[number];

export type BriefSessionLine = {
  title: string;
  startTime: string;
  endTime: string;
  roomName: string | null;
  /** Extra note (AV needs, waitlist, track, etc.). */
  note?: string | null;
};

export type BriefSection = {
  id: string;
  title: string;
  /** Plain bullet lines for email/SMS/card. */
  lines: string[];
  items?: BriefSessionLine[];
};

export type MorningBrief = {
  role: MorningBriefRole;
  eventId: string;
  eventName: string;
  eventSlug: string;
  timezone: string;
  dayKey: string;
  dayLabel: string;
  recipientName: string;
  headline: string;
  sections: BriefSection[];
  /** Relative app path for the deep link (e.g. /events/foo/me). */
  deepLinkPath: string;
};

export type MorningBriefRecipientData = {
  eventId: string;
  eventSlug: string;
  eventName: string;
  timezone: string;
  dayKey: string;
  role: MorningBriefRole;
  email: string;
  name: string;
  phone?: string | null;
  /** Registration-time SMS consent (TCPA). Required for SMS alongside prefs. */
  smsConsent?: boolean | null;
  clerkUserId?: string | null;
};

/** Input rows for pure role content builders (no Prisma). */
export type AttendeeBriefInput = {
  recipientName: string;
  eventName: string;
  eventSlug: string;
  eventId: string;
  timezone: string;
  dayKey: string;
  dayLabel: string;
  /** Today's agenda sessions (starred / signed-up). */
  sessions: BriefSessionLine[];
  /** Published sessions today that are KEYNOTE / highlights (not already on agenda). */
  highlights?: BriefSessionLine[];
};

export type SpeakerBriefInput = {
  recipientName: string;
  eventName: string;
  eventSlug: string;
  eventId: string;
  timezone: string;
  dayKey: string;
  dayLabel: string;
  sessions: Array<BriefSessionLine & { avNeeds?: string | null }>;
};

export type SponsorBriefInput = {
  recipientName: string;
  eventName: string;
  eventSlug: string;
  eventId: string;
  timezone: string;
  dayKey: string;
  dayLabel: string;
  companyName: string;
  boothNumber: string | null;
  boothLocation: string | null;
  incompleteBenefits: string[];
  eventSponsorId: string;
};

export type VolunteerBriefInput = {
  recipientName: string;
  eventName: string;
  eventSlug: string;
  eventId: string;
  timezone: string;
  dayKey: string;
  dayLabel: string;
  shifts: Array<{
    title: string;
    location: string | null;
    startTime: string | null;
    endTime: string | null;
  }>;
};

export type VendorBriefInput = {
  recipientName: string;
  eventName: string;
  eventSlug: string;
  eventId: string;
  timezone: string;
  dayKey: string;
  dayLabel: string;
  vendorName: string;
  contactPhone: string | null;
  notes: string | null;
};

export type OrganizerBriefInput = {
  recipientName: string;
  eventName: string;
  eventSlug: string;
  eventId: string;
  timezone: string;
  dayKey: string;
  dayLabel: string;
  registeredCount: number;
  checkedInCount: number;
  sessionCountToday: number;
  openBugReportCount: number;
  draftBroadcastCount: number;
};

export type ReviewerBriefInput = {
  recipientName: string;
  eventName: string;
  eventSlug: string;
  eventId: string;
  timezone: string;
  dayKey: string;
  dayLabel: string;
  pendingCount: number;
  scoredByYou: number;
  cfpCloseDate: string | null;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Local calendar day key YYYY-MM-DD in the given IANA timezone.
 */
export function localDayKey(
  when: Date | string,
  timezone: string
): string {
  const d = when instanceof Date ? when : new Date(when);
  if (Number.isNaN(d.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const values = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return `${values.year}-${values.month}-${values.day}`;
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function localDayLabel(
  when: Date | string,
  timezone: string
): string {
  const d = when instanceof Date ? when : new Date(when);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      timeZone: timezone,
    }).format(d);
  } catch {
    return d.toDateString();
  }
}

/** Local hour 0–23 in timezone; null on invalid. */
export function localHour(
  when: Date | string,
  timezone: string
): number | null {
  const d = when instanceof Date ? when : new Date(when);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const hourStr = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: 'numeric',
      hour12: false,
    }).format(d);
    // Some engines return "24" for midnight — normalize.
    const h = Number.parseInt(hourStr, 10);
    if (!Number.isFinite(h)) return null;
    if (h === 24) return 0;
    return h;
  } catch {
    return null;
  }
}

export function resolveMorningBriefLocalHour(
  envValue: string | undefined = process.env[MORNING_BRIEF_HOUR_ENV]
): number {
  const parsed = envValue != null ? Number.parseInt(envValue, 10) : NaN;
  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 23) {
    return parsed;
  }
  return DEFAULT_MORNING_BRIEF_LOCAL_HOUR;
}

/**
 * Whether `when` is inside quiet hours for the event timezone.
 * Quiet hours are [startHour, 24) ∪ [0, endHour) — default 21:00–07:00.
 */
export function isInQuietHours(
  when: Date | string,
  timezone: string,
  quiet: { startHour: number; endHour: number } = DEFAULT_QUIET_HOURS
): boolean {
  const hour = localHour(when, timezone);
  if (hour == null) return true; // fail closed — do not send
  const { startHour, endHour } = quiet;
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    // Same-day window e.g. 1–5
    return hour >= startHour && hour < endHour;
  }
  // Overnight e.g. 21–7
  return hour >= startHour || hour < endHour;
}

/**
 * True when the event's local hour matches the configured morning send hour
 * and we are not in quiet hours (redundant with hour match for default quiet).
 */
export function shouldSendMorningBriefNow(
  when: Date | string,
  timezone: string,
  localHourTarget: number = resolveMorningBriefLocalHour()
): boolean {
  if (isInQuietHours(when, timezone)) return false;
  const hour = localHour(when, timezone);
  return hour === localHourTarget;
}

/**
 * Event is "live" for morning briefs when local day falls within
 * [startDate day, endDate day] inclusive (event timezone).
 */
export function isEventDayForBrief(
  now: Date | string,
  startDate: Date | string,
  endDate: Date | string,
  timezone: string
): boolean {
  const today = localDayKey(now, timezone);
  const start = localDayKey(startDate, timezone);
  const end = localDayKey(endDate, timezone);
  if (!today || !start || !end) return false;
  return today >= start && today <= end;
}

/**
 * UTC bounds that cover a local calendar day in `timezone` (approx via
 * offset sampling). Used to query sessions starting "today".
 */
export function localDayUtcBounds(
  dayKey: string,
  timezone: string
): { start: Date; end: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return null;
  // Probe noon UTC for the day and walk to find the local midnight offset.
  // Strategy: binary-ish sample — for each hour of a wide UTC window, find
  // instants whose local dayKey matches.
  const [y, m, d] = dayKey.split('-').map((n) => Number.parseInt(n, 10));
  if (!y || !m || !d) return null;

  // Start search from day before to day after in UTC.
  const probeStart = Date.UTC(y, m - 1, d - 1, 0, 0, 0);
  const probeEnd = Date.UTC(y, m - 1, d + 2, 0, 0, 0);
  let first: number | null = null;
  let last: number | null = null;
  // 15-minute steps keep DST edges accurate enough for session queries.
  const step = 15 * 60_000;
  for (let t = probeStart; t < probeEnd; t += step) {
    if (localDayKey(new Date(t), timezone) === dayKey) {
      if (first == null) first = t;
      last = t;
    } else if (first != null && last != null) {
      break;
    }
  }
  if (first == null || last == null) return null;
  return {
    start: new Date(first),
    // last is the start of the last matching 15-min bucket; end is exclusive +step
    end: new Date(last + step),
  };
}

/** Format a short time range for display lines. */
export function formatBriefTimeRange(
  startTime: string,
  endTime: string,
  timezone: string
): string {
  try {
    const start = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(startTime));
    const end = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(endTime));
    return `${start} – ${end}`;
  } catch {
    return `${startTime} – ${endTime}`;
  }
}

function sessionLines(
  sessions: BriefSessionLine[],
  timezone: string
): string[] {
  return sessions.map((s) => {
    const when = formatBriefTimeRange(s.startTime, s.endTime, timezone);
    const room = s.roomName?.trim() ? ` · ${s.roomName.trim()}` : '';
    const note = s.note?.trim() ? ` (${s.note.trim()})` : '';
    return `${when}${room}: ${s.title}${note}`;
  });
}

/** Prefer organizer > reviewer > speaker > sponsor > volunteer > vendor > attendee. */
export function pickPrimaryRole(
  roles: readonly MorningBriefRole[]
): MorningBriefRole {
  for (const r of MORNING_BRIEF_ROLES) {
    if (roles.includes(r)) return r;
  }
  return 'attendee';
}

export function buildAttendeeBrief(input: AttendeeBriefInput): MorningBrief {
  const name = input.recipientName.trim() || 'there';
  const sections: BriefSection[] = [];

  if (input.sessions.length > 0) {
    sections.push({
      id: 'agenda',
      title: 'Your agenda today',
      lines: sessionLines(input.sessions, input.timezone),
      items: input.sessions,
    });
    const next = input.sessions[0];
    if (next) {
      const when = formatBriefTimeRange(
        next.startTime,
        next.endTime,
        input.timezone
      );
      sections.push({
        id: 'next',
        title: 'Where to be next',
        lines: [
          `${next.title} at ${when}${
            next.roomName?.trim() ? ` · ${next.roomName.trim()}` : ''
          }`,
        ],
      });
    }
  } else {
    sections.push({
      id: 'agenda',
      title: 'Your agenda today',
      lines: [
        'No reserved sessions yet — browse the schedule and build your day.',
      ],
    });
  }

  if (input.highlights && input.highlights.length > 0) {
    sections.push({
      id: 'highlights',
      title: "Don't miss",
      lines: sessionLines(input.highlights, input.timezone),
      items: input.highlights,
    });
  }

  return {
    role: 'attendee',
    eventId: input.eventId,
    eventName: input.eventName,
    eventSlug: input.eventSlug,
    timezone: input.timezone,
    dayKey: input.dayKey,
    dayLabel: input.dayLabel,
    recipientName: name,
    headline: `Good morning, ${name} — your day at ${input.eventName}`,
    sections,
    deepLinkPath: `/events/${input.eventSlug}/me`,
  };
}

export function buildSpeakerBrief(input: SpeakerBriefInput): MorningBrief {
  const name = input.recipientName.trim() || 'there';
  const sections: BriefSection[] = [];

  if (input.sessions.length > 0) {
    const items: BriefSessionLine[] = input.sessions.map((s) => ({
      title: s.title,
      startTime: s.startTime,
      endTime: s.endTime,
      roomName: s.roomName,
      note: s.avNeeds?.trim() || s.note || null,
    }));
    sections.push({
      id: 'speaking',
      title: 'Your session(s) today',
      lines: sessionLines(items, input.timezone),
      items,
    });
    sections.push({
      id: 'ready',
      title: 'Speaker-ready checklist',
      lines: [
        'Confirm room + start time above',
        'Arrive ~15 minutes early for AV / mic check',
        input.sessions.some((s) => s.avNeeds?.trim())
          ? 'Review AV notes on your session'
          : 'Note any last-minute AV needs with staff',
        'Open your speaker share kit from the speaker portal when ready',
      ],
    });
  } else {
    sections.push({
      id: 'speaking',
      title: 'Your session(s) today',
      lines: ['No sessions scheduled for you today.'],
    });
  }

  return {
    role: 'speaker',
    eventId: input.eventId,
    eventName: input.eventName,
    eventSlug: input.eventSlug,
    timezone: input.timezone,
    dayKey: input.dayKey,
    dayLabel: input.dayLabel,
    recipientName: name,
    headline: `Good morning, ${name} — speaker brief for ${input.eventName}`,
    sections,
    deepLinkPath: '/speaker',
  };
}

export function buildSponsorBrief(input: SponsorBriefInput): MorningBrief {
  const name = input.recipientName.trim() || 'there';
  const boothBits = [
    input.boothNumber?.trim() ? `Booth ${input.boothNumber.trim()}` : null,
    input.boothLocation?.trim() || null,
  ].filter((line): line is string => Boolean(line));

  const sections: BriefSection[] = [
    {
      id: 'booth',
      title: `${input.companyName} booth`,
      lines:
        boothBits.length > 0
          ? boothBits
          : ['Booth assignment not set yet — check with organizers.'],
    },
  ];

  if (input.incompleteBenefits.length > 0) {
    sections.push({
      id: 'deliverables',
      title: 'Open deliverables',
      lines: input.incompleteBenefits.slice(0, 8),
    });
  } else {
    sections.push({
      id: 'deliverables',
      title: 'Deliverables',
      lines: ['All tracked benefits are marked complete. Nice work.'],
    });
  }

  return {
    role: 'sponsor',
    eventId: input.eventId,
    eventName: input.eventName,
    eventSlug: input.eventSlug,
    timezone: input.timezone,
    dayKey: input.dayKey,
    dayLabel: input.dayLabel,
    recipientName: name,
    headline: `Good morning, ${name} — sponsor brief for ${input.eventName}`,
    sections,
    deepLinkPath: `/sponsor/${input.eventSponsorId}`,
  };
}

export function buildVolunteerBrief(input: VolunteerBriefInput): MorningBrief {
  const name = input.recipientName.trim() || 'there';
  const lines =
    input.shifts.length === 0
      ? ['No volunteer shifts scheduled for you today.']
      : input.shifts.map((s) => {
          const when =
            s.startTime && s.endTime
              ? formatBriefTimeRange(s.startTime, s.endTime, input.timezone)
              : s.startTime
                ? formatBriefTimeRange(
                    s.startTime,
                    s.startTime,
                    input.timezone
                  )
                : 'Time TBD';
          const loc = s.location?.trim() ? ` · ${s.location.trim()}` : '';
          return `${when}${loc}: ${s.title}`;
        });

  return {
    role: 'volunteer',
    eventId: input.eventId,
    eventName: input.eventName,
    eventSlug: input.eventSlug,
    timezone: input.timezone,
    dayKey: input.dayKey,
    dayLabel: input.dayLabel,
    recipientName: name,
    headline: `Good morning, ${name} — volunteer shifts at ${input.eventName}`,
    sections: [
      {
        id: 'shifts',
        title: "Today's shifts",
        lines,
      },
      {
        id: 'poc',
        title: 'Point of contact',
        lines: [
          'Find the volunteer lead or registration desk if you need anything.',
        ],
      },
    ],
    deepLinkPath: `/events/${input.eventSlug}/volunteers`,
  };
}

export function buildVendorBrief(input: VendorBriefInput): MorningBrief {
  const name = input.recipientName.trim() || 'there';
  const lines = [
    `Vendor: ${input.vendorName}`,
    input.contactPhone?.trim()
      ? `On-file phone: ${input.contactPhone.trim()}`
      : null,
    input.notes?.trim() ? `Notes: ${input.notes.trim()}` : null,
    'Confirm load-in / load-out windows with the organizing team on-site.',
  ].filter((l): l is string => Boolean(l));

  return {
    role: 'vendor',
    eventId: input.eventId,
    eventName: input.eventName,
    eventSlug: input.eventSlug,
    timezone: input.timezone,
    dayKey: input.dayKey,
    dayLabel: input.dayLabel,
    recipientName: name,
    headline: `Good morning, ${name} — vendor brief for ${input.eventName}`,
    sections: [
      {
        id: 'vendor',
        title: 'Today',
        lines,
      },
    ],
    deepLinkPath: `/events/${input.eventSlug}`,
  };
}

export function buildOrganizerBrief(input: OrganizerBriefInput): MorningBrief {
  const name = input.recipientName.trim() || 'there';
  const pace =
    input.registeredCount > 0
      ? Math.round((input.checkedInCount / input.registeredCount) * 100)
      : 0;

  return {
    role: 'organizer',
    eventId: input.eventId,
    eventName: input.eventName,
    eventSlug: input.eventSlug,
    timezone: input.timezone,
    dayKey: input.dayKey,
    dayLabel: input.dayLabel,
    recipientName: name,
    headline: `Ops brief — ${input.eventName} · ${input.dayLabel}`,
    sections: [
      {
        id: 'headcount',
        title: 'Headcount',
        lines: [
          `Checked in: ${input.checkedInCount} of ${input.registeredCount} registered (${pace}%)`,
          `No-shows so far (not checked in): ${Math.max(
            0,
            input.registeredCount - input.checkedInCount
          )}`,
        ],
      },
      {
        id: 'schedule',
        title: "Today's schedule",
        lines: [
          `${input.sessionCountToday} published session${
            input.sessionCountToday === 1 ? '' : 's'
          } on the board today`,
        ],
      },
      {
        id: 'ops',
        title: 'Open items',
        lines: [
          `Open / triaged bug reports: ${input.openBugReportCount}`,
          `Draft broadcasts: ${input.draftBroadcastCount}`,
        ],
      },
    ],
    deepLinkPath: `/organizer/events/${input.eventSlug}`,
  };
}

export function buildReviewerBrief(input: ReviewerBriefInput): MorningBrief {
  const name = input.recipientName.trim() || 'there';
  const deadline = input.cfpCloseDate
    ? (() => {
        try {
          return new Intl.DateTimeFormat('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            timeZone: input.timezone,
          }).format(new Date(input.cfpCloseDate!));
        } catch {
          return input.cfpCloseDate;
        }
      })()
    : null;

  return {
    role: 'reviewer',
    eventId: input.eventId,
    eventName: input.eventName,
    eventSlug: input.eventSlug,
    timezone: input.timezone,
    dayKey: input.dayKey,
    dayLabel: input.dayLabel,
    recipientName: name,
    headline: `CFP review brief — ${input.eventName}`,
    sections: [
      {
        id: 'progress',
        title: 'Review progress',
        lines: [
          `Submissions still needing scores: ${input.pendingCount}`,
          `Scores you've submitted: ${input.scoredByYou}`,
          deadline ? `CFP closes: ${deadline}` : 'CFP deadline not set',
        ],
      },
    ],
    deepLinkPath: '/reviewer',
  };
}

export function buildMorningBriefSubject(brief: MorningBrief): string {
  return `Morning brief · ${brief.eventName} · ${brief.dayLabel}`;
}

/**
 * Web-push payload for the morning brief (#74 B33 — push is a first-class
 * B8 channel alongside email/SMS). The caller sends via `sendPushToEmail`,
 * which already enforces the CommPreference push × event_updates opt-out.
 */
export function buildMorningBriefPushPayload(
  brief: MorningBrief,
  baseUrl?: string | null
): { title: string; body: string; url: string; tag: string } {
  const origin =
    baseUrl?.replace(/\/$/, '') ||
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    '';
  const url = origin ? `${origin}${brief.deepLinkPath}` : brief.deepLinkPath;
  return {
    title: buildMorningBriefSubject(brief),
    body: brief.headline,
    url,
    // Scoped to event+day+role: a RETRY of this same brief replaces its
    // own earlier notification instead of stacking (the service worker's
    // shared default tag would otherwise collapse it with every OTHER
    // push too). A different day or a different role for the same person
    // gets its own distinct tag, so those still show as separate pushes.
    tag: `morning-brief-${brief.eventId}-${brief.dayKey}-${brief.role}`,
  };
}

/**
 * Compact SMS body (keep under ~320 chars when possible; Twilio segments OK).
 */
export function buildMorningBriefSmsBody(
  brief: MorningBrief,
  baseUrl?: string | null
): string {
  const origin =
    baseUrl?.replace(/\/$/, '') ||
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    '';
  const link = origin
    ? `${origin}${brief.deepLinkPath}`
    : brief.deepLinkPath;

  const firstSection = brief.sections[0];
  const topLines = (firstSection?.lines ?? []).slice(0, 2);
  const parts = [
    `${brief.eventName} morning brief (${brief.role})`,
    ...topLines,
    `More: ${link}`,
  ];
  let body = parts.join('\n');
  if (body.length > 480) {
    body = body.slice(0, 477) + '…';
  }
  return body;
}

export function buildMorningBriefEmailBodies(
  brief: MorningBrief,
  baseUrl?: string | null
): { html: string; text: string } {
  const origin =
    baseUrl?.replace(/\/$/, '') ||
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    '';
  const link = origin
    ? `${origin}${brief.deepLinkPath}`
    : brief.deepLinkPath;

  const textBlocks: string[] = [
    brief.headline,
    '',
    brief.dayLabel,
    '',
  ];

  for (const section of brief.sections) {
    textBlocks.push(section.title);
    for (const line of section.lines) {
      textBlocks.push(`• ${line}`);
    }
    textBlocks.push('');
  }

  textBlocks.push(`Open in app: ${link}`);
  textBlocks.push('');
  textBlocks.push(
    'You received this as an event logistics update. Manage preferences at /preferences.'
  );

  const text = textBlocks.join('\n');

  const sectionHtml = brief.sections
    .map((section) => {
      const items = section.lines
        .map((line) => `<li>${escapeHtml(line)}</li>`)
        .join('');
      return `
  <h2 style="font-size:16px;margin:20px 0 8px;">${escapeHtml(section.title)}</h2>
  <ul style="margin:0;padding-left:20px;">${items}</ul>`;
    })
    .join('');

  const html = `
<!DOCTYPE html>
<html>
<body style="font-family: system-ui, -apple-system, Segoe UI, sans-serif; line-height: 1.5; color: #111;">
  <p style="font-size:12px;text-transform:uppercase;letter-spacing:0.06em;color:#555;">Morning brief · ${escapeHtml(brief.role)}</p>
  <h1 style="font-size:20px;margin:8px 0;">${escapeHtml(brief.headline)}</h1>
  <p style="color:#555;margin:0 0 12px;">${escapeHtml(brief.dayLabel)}</p>
  ${sectionHtml}
  <p style="margin-top:24px;"><a href="${escapeHtml(link)}">Open in Conference OS</a></p>
  <p style="color:#666;font-size:12px;">Event logistics update (event_updates). Manage email preferences from your preferences page.</p>
</body>
</html>`.trim();

  return { html, text };
}

/** Resend / Twilio idempotency key for one day × event × email × role. */
export function morningBriefIdempotencyKey(input: {
  eventId: string;
  email: string;
  dayKey: string;
  role: MorningBriefRole;
  channel: 'email' | 'sms';
}): string {
  const email = input.email.trim().toLowerCase();
  return `morning-brief-${input.channel}-${input.eventId}-${email}-${input.dayKey}-${input.role}`;
}
