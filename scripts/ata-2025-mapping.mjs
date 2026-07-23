/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * ata-2025-mapping.mjs
 *
 * Pure mapping/cleanup helpers for the All Things Open AI 2025 import
 * (scripts/import-ata-2025.mjs). No DB, no I/O — unit-tested in
 * scripts/import-ata-2025.test.mjs, mirroring ata-2026-mapping.mjs.
 *
 * Source-of-truth notes:
 *   - The authoritative 2025 timetable is the JSON blob embedded in
 *     https://2025.allthingsai.org/schedule (cached at
 *     prisma/seed-data/wp-schedule-2025.json). Its `cat` field encodes
 *     "<track> - <room>" ("AI Builders - Cinema 2") or a plain slot
 *     kind ("Break", "Registration", "Socials").
 *   - Both event days are in America/New_York DST (-04:00): DST began
 *     2025-03-09, the event ran 2025-03-17/18.
 */

export const EVENT_DAY_TO_DATE_2025 = Object.freeze({
  monday: '2025-03-17',
  tuesday: '2025-03-18',
});

/** "Monday"/"Tuesday" (WP day label) → canonical day key. */
export function parseWpDay(text) {
  const t = String(text || '').trim().toLowerCase();
  if (t.startsWith('mon')) return 'monday';
  if (t.startsWith('tue')) return 'tuesday';
  throw new Error(`Unrecognized 2025 schedule day: ${JSON.stringify(text)}`);
}

const TIME_TOKEN = /^(\d{1,2}):(\d{2})\s*([AaPp])\.?[Mm]\.?$/;

export function to24Hour(token) {
  const m = TIME_TOKEN.exec(String(token || '').trim());
  if (!m) throw new Error(`Bad time token: ${JSON.stringify(token)}`);
  let hour = parseInt(m[1], 10);
  const minute = parseInt(m[2], 10);
  const meridiem = m[3].toUpperCase();
  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) {
    throw new Error(`Bad time token: ${JSON.stringify(token)}`);
  }
  if (meridiem === 'A') {
    if (hour === 12) hour = 0;
  } else if (hour !== 12) {
    hour += 12;
  }
  return { hour, minute };
}

/**
 * ("monday", "9:00 am", "12:00 pm") → concrete ISO start/end anchored
 * to the fixed 2025 event dates, always -04:00 (see header).
 * A missing/empty end falls back to start + 50 minutes.
 */
export function parseWpTime(day, start, end) {
  const date = EVENT_DAY_TO_DATE_2025[day];
  if (!date) throw new Error(`Unrecognized event day: ${JSON.stringify(day)}`);
  const toIso = ({ hour, minute }) =>
    `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-04:00`;
  const s = to24Hour(start);
  let e;
  if (end && String(end).trim()) {
    e = to24Hour(end);
  } else {
    e = { hour: s.hour, minute: s.minute + 50 };
    if (e.minute >= 60) {
      e.hour += 1;
      e.minute -= 60;
    }
  }
  return { startTime: toIso(s), endTime: toIso(e) };
}

/** Rooms that existed at the Carolina Theatre for the 2025 event. */
export const ROOMS_2025 = Object.freeze(['Fletcher Hall', 'Cinema 1', 'Cinema 2']);

const CAT_ROOM = new RegExp(`\\s*[–—-]\\s*(${ROOMS_2025.join('|')})\\s*$`);

const TRACK_NORMALIZE = Object.freeze({
  Keynotes: 'Keynote',
  'Guest Lecture': 'Guest Lectures',
});

/**
 * Parse a WP `cat` label into { track, room, kind }.
 *   "AI Builders - Cinema 2" → { track: "AI Builders", room: "Cinema 2", kind: "session" }
 *   "Keynotes - Fletcher Hall" → { track: "Keynote", room: "Fletcher Hall", kind: "session" }
 *   "Break" / "Registration" / "Socials" → { track: null, room: null, kind: <lowercased> }
 */
export function parseCat(cat) {
  const raw = String(cat || '').trim();
  if (!raw) return { track: null, room: null, kind: 'session' };
  const m = CAT_ROOM.exec(raw);
  if (m) {
    let track = raw.replace(CAT_ROOM, '').trim().replace(/\s+/g, ' ');
    track = TRACK_NORMALIZE[track] || track;
    return { track, room: m[1], kind: 'session' };
  }
  const kind = raw.toLowerCase();
  if (['break', 'registration', 'socials'].includes(kind)) {
    return { track: null, room: null, kind };
  }
  return { track: TRACK_NORMALIZE[raw] || raw, room: null, kind: 'session' };
}

/** Map a slot (parsed cat + title) to a ConferenceOS SessionType. */
export function mapSessionType({ track, kind }, title) {
  const t = String(title || '').toLowerCase();
  if (kind === 'break') return /lunch/.test(t) ? 'LUNCH' : 'BREAK';
  if (kind === 'registration') return 'NETWORKING';
  if (kind === 'socials') return 'NETWORKING';
  if (/^lunch\b/.test(t)) return 'LUNCH';
  if (/check-?in|registration/.test(t)) return 'NETWORKING';
  if (track === 'Keynote') return 'KEYNOTE';
  if (track === 'Ignite Talks') return 'LIGHTNING';
  if (/^workshop/i.test(track || '')) return 'WORKSHOP';
  return 'TALK';
}

/**
 * Utility slots (breaks, lunches, registration, socials) share one WP
 * link slug ("break" × 13). Give each occurrence a deterministic unique
 * slug; real talks keep their canonical WP slug untouched.
 */
export function sessionSlugFor(slug, day, startTime, isUtility) {
  if (!isUtility) return slug;
  const hm = /T(\d{2}):(\d{2})/.exec(startTime);
  return `${slug}-2025-${day}-${hm ? hm[1] + hm[2] : 'x'}`;
}

const BOILERPLATE_MARKERS = Object.freeze([
  'Keep In Touch Join thousands of technologists',
  'Join thousands of technologists for event and educational resources',
]);

/** Cut trailing mailing-list/footer boilerplate off scraped prose. */
export function stripBoilerplate(text) {
  let t = String(text || '');
  for (const marker of BOILERPLATE_MARKERS) {
    const i = t.indexOf(marker);
    if (i !== -1) t = t.slice(0, i);
  }
  return t.trim();
}

export function stripTitlePrefix(title) {
  return String(title || '').replace(/^Session:\s*/i, '').trim();
}

const NAV_CHROME = /^About\s+Register\s+Speakers\s+Schedule\s+Sponsors\s+Subscribe\s+News\s+/i;

/** Remove scraped nav chrome + the repeated title echo from a description. */
export function cleanDescription(description, title) {
  let d = String(description || '').replace(NAV_CHROME, '');
  const clean = stripTitlePrefix(title);
  for (const echo of [`Session: ${clean}`, clean]) {
    if (echo && d.startsWith(echo)) {
      d = d.slice(echo.length);
      break;
    }
  }
  return stripBoilerplate(d).trim();
}

/** Deployed archive site that actually serves /2025/* and /2026/* assets. */
export const ASSET_BASE = 'https://allthingsai-org.vercel.app';

export function absoluteAsset(p) {
  if (!p) return null;
  if (/^https?:\/\//.test(p)) return p;
  return `${ASSET_BASE}${String(p).startsWith('/') ? '' : '/'}${p}`;
}

/** Normalize a person name for matching ("  BJ  Hargrave " → "bj hargrave"). */
export function nameKey(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Sponsor tier display order + logo sizing shared by both years. */
export const TIER_ORDER = Object.freeze([
  'Presenting',
  'Platinum',
  'Gold',
  'Silver',
  'Bronze',
  'Media',
  'Social',
  'Track',
  'Community Partner',
]);

export function tierMeta(name) {
  const idx = TIER_ORDER.indexOf(name);
  if (idx === -1) throw new Error(`Unknown sponsor tier: ${JSON.stringify(name)}`);
  const logoSize =
    idx <= 1 ? 'large' : name === 'Gold' || name === 'Silver' ? 'medium' : 'small';
  return { displayOrder: idx + 1, logoSize };
}
