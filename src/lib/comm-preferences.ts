/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #50: per-channel × per-category messaging opt-in (CAN-SPAM/TCPA).
 *
 * Defaults: contacts are opted in unless a CommPreference row says otherwise.
 * Transactional (service) messages are always allowed.
 * Marketing / event_updates / community respect opt-outs.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { normalizePhone } from '@/lib/twilio';

export const COMM_CHANNELS = ['email', 'sms', 'push'] as const;
export type CommChannel = (typeof COMM_CHANNELS)[number];

export const COMM_CATEGORIES = [
  'transactional',
  'marketing',
  'event_updates',
  'community',
] as const;
export type CommCategory = (typeof COMM_CATEGORIES)[number];

/** Categories that STOP (SMS) must flip off. Transactional stays on. */
const SMS_STOP_CATEGORIES = [
  'marketing',
  'event_updates',
] as const satisfies readonly CommCategory[];

/** Broadcast / organizer group sends map to event_updates by default. */
export const BROADCAST_COMM_CATEGORY: CommCategory = 'event_updates';

export const CATEGORY_LABELS: Record<CommCategory, string> = {
  transactional: 'Transactional',
  marketing: 'Marketing',
  event_updates: 'Event updates',
  community: 'Community',
};

export const CATEGORY_DESCRIPTIONS: Record<CommCategory, string> = {
  transactional:
    'Service messages required to operate your account or ticket (receipts, transfer links, security). Always on under CAN-SPAM — these are not marketing.',
  marketing:
    'Promotional content: offers, upsells, and marketing campaigns.',
  event_updates:
    'Event logistics and organizer announcements (schedule changes, reminders, broadcasts).',
  community:
    'Community newsletters, meetups, Beehiiv community invites, and optional non-event messaging. Community invites require an explicit opt-in (not on by default).',
};

export const CHANNEL_LABELS: Record<CommChannel, string> = {
  email: 'Email',
  sms: 'SMS / text',
  push: 'Web push',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

export type PreferenceCell = {
  channel: CommChannel;
  category: CommCategory;
  optedIn: boolean;
  /** True when no row exists — default opted-in. */
  isDefault: boolean;
};

export type PreferenceMatrix = {
  email: string;
  phone: string | null;
  clerkUserId: string | null;
  cells: PreferenceCell[];
};

/** Minimal Prisma surface used by this module (injectable in tests). */
export type CommPreferenceDb = {
  commPreference: {
    findUnique: (args: {
      where: {
        email_channel_category: {
          email: string;
          channel: string;
          category: string;
        };
      };
      select?: { optedIn?: boolean; phone?: boolean; clerkUserId?: boolean };
    }) => Promise<{ optedIn: boolean; phone?: string | null; clerkUserId?: string | null } | null>;
    findMany: (args: {
      where: Record<string, unknown>;
      select?: Record<string, boolean>;
    }) => Promise<
      Array<{
        email?: string;
        channel?: string;
        category?: string;
        optedIn?: boolean;
        phone?: string | null;
        clerkUserId?: string | null;
      }>
    >;
    upsert: (args: {
      where: {
        email_channel_category: {
          email: string;
          channel: string;
          category: string;
        };
      };
      create: {
        email: string;
        channel: string;
        category: string;
        optedIn: boolean;
        phone?: string | null;
        clerkUserId?: string | null;
      };
      update: {
        optedIn: boolean;
        phone?: string | null;
        clerkUserId?: string | null;
      };
    }) => Promise<unknown>;
  };
  registration?: {
    findMany: (args: {
      where: Record<string, unknown>;
      select: { email: boolean; phone?: boolean };
      take?: number;
    }) => Promise<Array<{ email: string; phone?: string | null }>>;
  };
};

export function normalizeCommEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidCommEmail(email: string): boolean {
  const normalized = normalizeCommEmail(email);
  return normalized.length > 0 && normalized.length <= 320 && EMAIL_RE.test(normalized);
}

export function isCommChannel(value: string): value is CommChannel {
  return (COMM_CHANNELS as readonly string[]).includes(value);
}

export function isCommCategory(value: string): value is CommCategory {
  return (COMM_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Pure opt-in decision given a stored row (or null when no row).
 * Transactional is always allowed. Missing row = default opted-in.
 */
export function evaluateCanSend(
  category: CommCategory,
  storedOptedIn: boolean | null | undefined
): boolean {
  if (category === 'transactional') return true;
  if (storedOptedIn === false) return false;
  return true;
}

/**
 * Whether a message of this channel+category may be sent to email.
 * Default opted-in unless a CommPreference row says optedIn=false.
 * Transactional always allowed.
 */
export async function canSend(
  email: string,
  channel: CommChannel,
  category: CommCategory,
  db: CommPreferenceDb
): Promise<boolean> {
  if (!isValidCommEmail(email)) return false;
  if (category === 'transactional') return true;

  const normalized = normalizeCommEmail(email);
  const row = await db.commPreference.findUnique({
    where: {
      email_channel_category: {
        email: normalized,
        channel,
        category,
      },
    },
    select: { optedIn: true },
  });

  return evaluateCanSend(category, row?.optedIn);
}

/**
 * Batch load emails that have explicitly opted out of channel+category.
 * Transactional returns an empty set (never opted out).
 */
export async function getOptedOutEmails(
  emails: string[],
  channel: CommChannel,
  category: CommCategory,
  db: CommPreferenceDb
): Promise<Set<string>> {
  if (category === 'transactional') return new Set();

  const normalized = [
    ...new Set(
      emails
        .map((e) => normalizeCommEmail(e))
        .filter((e) => isValidCommEmail(e))
    ),
  ];
  if (normalized.length === 0) return new Set();

  const rows = await db.commPreference.findMany({
    where: {
      email: { in: normalized },
      channel,
      category,
      optedIn: false,
    },
    select: { email: true },
  });

  return new Set(
    rows
      .map((r) => (typeof r.email === 'string' ? normalizeCommEmail(r.email) : ''))
      .filter(Boolean)
  );
}

export type UpsertPreferenceInput = {
  email: string;
  channel: CommChannel;
  category: CommCategory;
  optedIn: boolean;
  phone?: string | null;
  clerkUserId?: string | null;
};

/**
 * Upsert on the unique key [email, channel, category].
 * Transactional is forced optedIn=true (always-on).
 */
export async function upsertCommPreference(
  input: UpsertPreferenceInput,
  db: CommPreferenceDb
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isValidCommEmail(input.email)) {
    return { ok: false, error: 'Enter a valid email address' };
  }
  if (!isCommChannel(input.channel)) {
    return { ok: false, error: 'Invalid channel' };
  }
  if (!isCommCategory(input.category)) {
    return { ok: false, error: 'Invalid category' };
  }

  const email = normalizeCommEmail(input.email);
  const optedIn =
    input.category === 'transactional' ? true : Boolean(input.optedIn);
  const phone = input.phone ? normalizePhone(input.phone) : null;

  await db.commPreference.upsert({
    where: {
      email_channel_category: {
        email,
        channel: input.channel,
        category: input.category,
      },
    },
    create: {
      email,
      channel: input.channel,
      category: input.category,
      optedIn,
      phone,
      clerkUserId: input.clerkUserId ?? null,
    },
    update: {
      optedIn,
      ...(phone !== undefined ? { phone } : {}),
      ...(input.clerkUserId !== undefined
        ? { clerkUserId: input.clerkUserId }
        : {}),
    },
  });

  return { ok: true };
}

/**
 * Build the full channel × category matrix for an email (defaults filled in).
 */
export async function getPreferenceMatrix(
  email: string,
  db: CommPreferenceDb
): Promise<PreferenceMatrix | null> {
  if (!isValidCommEmail(email)) return null;
  const normalized = normalizeCommEmail(email);

  const rows = await db.commPreference.findMany({
    where: { email: normalized },
    select: {
      channel: true,
      category: true,
      optedIn: true,
      phone: true,
      clerkUserId: true,
    },
  });

  const byKey = new Map<string, { optedIn: boolean }>();
  let phone: string | null = null;
  let clerkUserId: string | null = null;
  for (const row of rows) {
    if (typeof row.channel !== 'string' || typeof row.category !== 'string') {
      continue;
    }
    byKey.set(`${row.channel}:${row.category}`, {
      optedIn: row.optedIn !== false,
    });
    if (!phone && row.phone) phone = row.phone;
    if (!clerkUserId && row.clerkUserId) clerkUserId = row.clerkUserId;
  }

  const cells: PreferenceCell[] = [];
  for (const channel of COMM_CHANNELS) {
    for (const category of COMM_CATEGORIES) {
      const stored = byKey.get(`${channel}:${category}`);
      const isDefault = !stored;
      const optedIn =
        category === 'transactional'
          ? true
          : stored
            ? stored.optedIn
            : true;
      cells.push({ channel, category, optedIn, isDefault });
    }
  }

  return { email: normalized, phone, clerkUserId, cells };
}

/** STOP / unsubscribe keywords per TCPA common carriers. */
const STOP_KEYWORDS = new Set([
  'stop',
  'stopall',
  'unsubscribe',
  'cancel',
  'end',
  'quit',
]);

/**
 * START / UNSTOP re-subscribe keywords. YES is intentionally excluded:
 * owner decision on #1610 cut the "text YES to confirm" opt-in flow, and
 * treating YES as START would reintroduce that confirmation path.
 */
const START_KEYWORDS = new Set(['start', 'unstop']);

function normalizeSmsKeyword(body: string | null | undefined): string | null {
  if (!body) return null;
  return body.trim().toLowerCase().replace(/[!.,]+$/g, '');
}

export function isSmsStopBody(body: string | null | undefined): boolean {
  const token = normalizeSmsKeyword(body);
  return token !== null && STOP_KEYWORDS.has(token);
}

export function isSmsStartBody(body: string | null | undefined): boolean {
  const token = normalizeSmsKeyword(body);
  return token !== null && START_KEYWORDS.has(token);
}

export type SmsStopResult = {
  ok: boolean;
  phone: string | null;
  emailsUpdated: string[];
  error?: string;
};

async function resolveEmailsForSmsPhone(
  phone: string,
  db: CommPreferenceDb
): Promise<string[]> {
  const emails = new Set<string>();

  const prefRows = await db.commPreference.findMany({
    where: { phone, channel: 'sms' },
    select: { email: true },
  });
  for (const row of prefRows) {
    if (typeof row.email === 'string' && isValidCommEmail(row.email)) {
      emails.add(normalizeCommEmail(row.email));
    }
  }

  if (db.registration) {
    // Match common stored variants of the same E.164 number (no full-table scan).
    const digits = phone.replace(/\D/g, '');
    const national = digits.startsWith('1') && digits.length === 11
      ? digits.slice(1)
      : digits;
    const variants = [
      ...new Set(
        [
          phone,
          digits,
          national,
          national.length === 10
            ? `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`
            : '',
          national.length === 10
            ? `${national.slice(0, 3)}-${national.slice(3, 6)}-${national.slice(6)}`
            : '',
        ].filter(Boolean)
      ),
    ];
    const regs = await db.registration.findMany({
      where: { phone: { in: variants } },
      select: { email: true, phone: true },
      take: 200,
    });
    for (const reg of regs) {
      if (normalizePhone(reg.phone) === phone && isValidCommEmail(reg.email)) {
        emails.add(normalizeCommEmail(reg.email));
      }
    }
  }

  return [...emails];
}

async function applySmsKeywordOptIn(
  rawPhone: string,
  optedIn: boolean,
  db: CommPreferenceDb
): Promise<SmsStopResult> {
  const phone = normalizePhone(rawPhone);
  if (!phone) {
    return {
      ok: false,
      phone: null,
      emailsUpdated: [],
      error: 'Invalid phone number',
    };
  }

  const emails = await resolveEmailsForSmsPhone(phone, db);

  // If we only know the phone, inventing a synthetic email is wrong — unique
  // key needs email. Without an email we can only update existing rows that
  // already store this phone.
  const emailsUpdated: string[] = [];

  for (const email of emails) {
    for (const category of SMS_STOP_CATEGORIES) {
      await upsertCommPreference(
        {
          email,
          channel: 'sms',
          category,
          optedIn,
          phone,
        },
        db
      );
    }
    emailsUpdated.push(email);
  }

  return {
    ok: true,
    phone,
    emailsUpdated,
  };
}

/**
 * Apply SMS STOP: set optedIn=false for marketing + event_updates on channel sms
 * for every email known for this phone (preference rows + registrations).
 */
export async function applySmsStop(
  rawPhone: string,
  db: CommPreferenceDb
): Promise<SmsStopResult> {
  return applySmsKeywordOptIn(rawPhone, false, db);
}

/**
 * Apply SMS START/UNSTOP: restore optedIn=true for marketing + event_updates
 * on channel sms for every email known for this phone.
 *
 * CommPreference has no optInStatus enum; optedIn=true is the CONFIRMED
 * re-subscribe state the inbound router contract names.
 */
export async function applySmsStart(
  rawPhone: string,
  db: CommPreferenceDb
): Promise<SmsStopResult> {
  return applySmsKeywordOptIn(rawPhone, true, db);
}

function preferenceTokenSecret(): string | null {
  const secret =
    process.env.COMM_PREFERENCE_TOKEN_SECRET?.trim() ||
    process.env.CLERK_SECRET_KEY?.trim() ||
    '';
  if (!secret || secret.includes('placeholder')) return null;
  return secret;
}

/**
 * Issue a signed, authless preference-management token for an email.
 * Returns null when no signing secret is configured.
 */
export function issuePreferenceToken(
  email: string,
  now = new Date()
): string | null {
  if (!isValidCommEmail(email)) return null;
  const secret = preferenceTokenSecret();
  if (!secret) return null;

  const exp = now.getTime() + TOKEN_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({ e: normalizeCommEmail(email), exp }),
    'utf8'
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyPreferenceToken(
  token: string,
  now = new Date()
): { email: string } | null {
  if (!token || typeof token !== 'string') return null;
  const secret = preferenceTokenSecret();
  if (!secret) return null;

  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expected = createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }

  try {
    const json = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    ) as { e?: unknown; exp?: unknown };
    if (typeof json.e !== 'string' || !isValidCommEmail(json.e)) return null;
    if (typeof json.exp !== 'number' || json.exp <= now.getTime()) return null;
    return { email: normalizeCommEmail(json.e) };
  } catch {
    return null;
  }
}

export function buildPreferencesUrl(
  baseUrl: string,
  email: string
): string | null {
  const token = issuePreferenceToken(email);
  if (!token) return null;
  const base = baseUrl.replace(/\/$/, '');
  return `${base}/preferences?token=${encodeURIComponent(token)}`;
}
