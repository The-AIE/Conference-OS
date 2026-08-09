/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Organizer activity feed taxonomy + pure helpers (#790 / C2).
 *
 * Backed by `DomainEvent` (C1 write path). Category filters hide noisy
 * streams; preferences persist per organizer in localStorage (no schema).
 */

export const ACTIVITY_CATEGORIES = [
  'registration',
  'webinar',
  'media',
  'sponsor',
  'speaker',
  'cfp',
  'project',
] as const;

export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export const ACTIVITY_CATEGORY_LABELS: Record<ActivityCategory, string> = {
  registration: 'Registration',
  webinar: 'Webinar',
  media: 'Media',
  sponsor: 'Sponsor',
  speaker: 'Speaker',
  cfp: 'CFP',
  project: 'Projects',
};

/** Default page size for the organizer activity list (keyset pagination). */
export const ACTIVITY_FEED_PAGE_SIZE = 50;

/**
 * localStorage key prefix. Full key is
 * `cos.activity.hiddenCategories.v1:{organizerKey}` so filters follow the
 * signed-in organizer (or a stable demo/local key), not the event.
 */
export const ACTIVITY_FILTER_STORAGE_PREFIX =
  'cos.activity.hiddenCategories.v1';

export function activityFilterStorageKey(organizerKey: string): string {
  const safe = (organizerKey || 'local').trim().slice(0, 128) || 'local';
  return `${ACTIVITY_FILTER_STORAGE_PREFIX}:${safe}`;
}

/**
 * Map a DomainEvent `name` to a feed category.
 *
 * C1 emits dotted names (`registration.created`, `speaker.asset.submitted`, …).
 * Prefix rules are intentionally broad so B3/G* write paths land in the right
 * filter chip without a third table.
 */
export function categoryForEventName(name: string): ActivityCategory | null {
  const n = (name || '').trim().toLowerCase();
  if (!n) return null;

  if (
    n.startsWith('registration.') ||
    n.startsWith('registrations.') ||
    n === 'registration' ||
    n.startsWith('checkin.') ||
    n.startsWith('check_in.') ||
    n.startsWith('ticket.')
  ) {
    return 'registration';
  }

  if (
    n.startsWith('webinar.') ||
    n.startsWith('virtual_registration.') ||
    n.startsWith('virtual.registration.') ||
    n.startsWith('virtual-registration.')
  ) {
    return 'webinar';
  }

  if (
    n.startsWith('media.') ||
    n.startsWith('media_partner.') ||
    n.startsWith('press.') ||
    n.startsWith('announcement.')
  ) {
    return 'media';
  }

  if (n.startsWith('sponsor.') || n.startsWith('sponsorship.')) {
    return 'sponsor';
  }

  if (
    n.startsWith('speaker.') ||
    n.startsWith('profile.') ||
    n.startsWith('asset.') ||
    n === 'session.slides_uploaded' ||
    n.startsWith('session.speaker')
  ) {
    return 'speaker';
  }

  if (n.startsWith('cfp.') || n.startsWith('proposal.')) {
    return 'cfp';
  }

  if (n.startsWith('project.')) {
    return 'project';
  }

  return null;
}

/** Prisma `startsWith` prefixes that cover one category. */
export function namePrefixesForCategory(category: ActivityCategory): string[] {
  switch (category) {
    case 'registration':
      return ['registration.', 'registrations.', 'checkin.', 'check_in.', 'ticket.'];
    case 'webinar':
      return [
        'webinar.',
        'virtual_registration.',
        'virtual.registration.',
        'virtual-registration.',
      ];
    case 'media':
      return ['media.', 'media_partner.', 'press.', 'announcement.'];
    case 'sponsor':
      return ['sponsor.', 'sponsorship.'];
    case 'speaker':
      return ['speaker.', 'profile.', 'asset.', 'session.slides', 'session.speaker'];
    case 'cfp':
      return ['cfp.', 'proposal.'];
    case 'project':
      return ['project.'];
    default: {
      const _exhaustive: never = category;
      return _exhaustive;
    }
  }
}

export function visibleCategories(
  hidden: readonly ActivityCategory[]
): ActivityCategory[] {
  const hide = new Set(hidden);
  return ACTIVITY_CATEGORIES.filter((c) => !hide.has(c));
}

export function isActivityCategory(value: string): value is ActivityCategory {
  return (ACTIVITY_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Parse `?hide=registration,webinar` (or repeated) into a de-duped category list.
 */
export function parseHiddenCategoriesParam(
  raw: string | string[] | null | undefined
): ActivityCategory[] {
  const parts: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      parts.push(...item.split(','));
    }
  } else if (typeof raw === 'string' && raw.trim()) {
    parts.push(...raw.split(','));
  }
  const out: ActivityCategory[] = [];
  const seen = new Set<ActivityCategory>();
  for (const part of parts) {
    const key = part.trim().toLowerCase();
    if (isActivityCategory(key) && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

export function serializeHiddenCategories(
  hidden: readonly ActivityCategory[]
): string {
  const ordered = ACTIVITY_CATEGORIES.filter((c) => hidden.includes(c));
  return ordered.join(',');
}

export function readHiddenCategoriesFromStorage(
  organizerKey: string
): ActivityCategory[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(
      activityFilterStorageKey(organizerKey)
    );
    if (raw == null) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parseHiddenCategoriesParam(parsed.map(String).join(','));
  } catch {
    return null;
  }
}

export function writeHiddenCategoriesToStorage(
  organizerKey: string,
  hidden: readonly ActivityCategory[]
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      activityFilterStorageKey(organizerKey),
      JSON.stringify(serializeHiddenCategories(hidden).split(',').filter(Boolean))
    );
  } catch {
    // Private mode / quota — filter still works for this session via URL.
  }
}

export type ActivityActorType = 'HUMAN' | 'API_KEY' | 'AGENT' | 'SYSTEM';

export interface ActivityFeedItem {
  id: string;
  name: string;
  category: ActivityCategory;
  categoryLabel: string;
  summary: string;
  href: string | null;
  actorType: ActivityActorType;
  actorId: string | null;
  createdAt: string;
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as JsonRecord;
  }
  return {};
}

function stringField(record: JsonRecord, ...keys: string[]): string | null {
  for (const key of keys) {
    const v = record[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

/**
 * Human-readable row title. Prefers payload.summary (C1 contract), then
 * sensible field fall-backs, then a title-cased event name.
 */
export function summarizeActivity(name: string, payload: unknown): string {
  const p = asRecord(payload);
  const explicit = stringField(p, 'summary', 'title', 'message');
  if (explicit) return explicit.slice(0, 280);

  const person =
    stringField(p, 'attendeeName', 'speakerName', 'fullName', 'name') ||
    [stringField(p, 'firstName'), stringField(p, 'lastName')]
      .filter(Boolean)
      .join(' ')
      .trim() ||
    stringField(p, 'email');

  const subject =
    stringField(p, 'companyName', 'sponsorName', 'sessionTitle', 'talkTitle') ||
    person;

  const action = name.split('.').slice(1).join(' ').replace(/_/g, ' ');
  const head = name.split('.')[0] ?? name;
  if (subject && action) {
    return `${subject} — ${head} ${action}`.slice(0, 280);
  }
  if (subject) return subject.slice(0, 280);

  return name
    .replace(/[._]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 280);
}

/**
 * Deep-link into the organizer workspace for the underlying record.
 * Uses payload.href when it is a same-origin organizer path; otherwise
 * derives a section URL from category + known id fields.
 */
export function buildActivityHref(
  eventSlug: string,
  category: ActivityCategory,
  payload: unknown,
  name?: string
): string | null {
  const slug = eventSlug.trim();
  if (!slug) return null;
  const base = `/organizer/events/${encodeURIComponent(slug)}`;
  const p = asRecord(payload);

  const explicit = stringField(p, 'href', 'organizerHref', 'url');
  if (explicit) {
    if (explicit.startsWith(`/organizer/events/${slug}`)) return explicit;
    if (explicit.startsWith('/organizer/')) return explicit;
  }

  switch (category) {
    case 'registration': {
      const regId = stringField(p, 'registrationId', 'subjectId', 'entityId');
      const email = stringField(p, 'email');
      if (email) {
        return `${base}/registrations?search=${encodeURIComponent(email)}`;
      }
      if (regId && name?.includes('check')) {
        return `${base}/checkin`;
      }
      return `${base}/registrations`;
    }
    case 'webinar': {
      const sessionId = stringField(p, 'sessionId', 'virtualSessionId');
      if (sessionId) return `${base}/virtual#session-${encodeURIComponent(sessionId)}`;
      return `${base}/virtual`;
    }
    case 'media':
      // Media room UI lands with #771; until then surface the feed itself.
      return `${base}/activity`;
    case 'sponsor': {
      const sponsorId = stringField(
        p,
        'eventSponsorId',
        'sponsorId',
        'subjectId'
      );
      if (sponsorId) {
        return `${base}/sponsorship?sponsorId=${encodeURIComponent(sponsorId)}`;
      }
      return `${base}/sponsorship`;
    }
    case 'speaker': {
      const sessionId = stringField(p, 'sessionId');
      if (sessionId) {
        return `${base}/schedule?sessionId=${encodeURIComponent(sessionId)}`;
      }
      const speakerId = stringField(p, 'speakerId', 'subjectId');
      if (speakerId) {
        return `${base}/schedule?speakerId=${encodeURIComponent(speakerId)}`;
      }
      return `${base}/schedule`;
    }
    case 'cfp': {
      const submissionId = stringField(
        p,
        'cfpSubmissionId',
        'submissionId',
        'subjectId'
      );
      if (submissionId) {
        return `${base}/cfp?submissionId=${encodeURIComponent(submissionId)}`;
      }
      return `${base}/cfp`;
    }
    case 'project': {
      const projectId = stringField(p, 'projectId', 'subjectId');
      const taskId = stringField(p, 'taskId');
      if (projectId && taskId) {
        return `${base}/projects/${encodeURIComponent(projectId)}?taskId=${encodeURIComponent(taskId)}`;
      }
      if (projectId) {
        return `${base}/projects/${encodeURIComponent(projectId)}`;
      }
      return `${base}/projects`;
    }
    default: {
      const _exhaustive: never = category;
      return _exhaustive;
    }
  }
}

export function mapDomainEventToFeedItem(input: {
  id: string;
  name: string;
  payload: unknown;
  actorType: ActivityActorType;
  actorId: string | null;
  createdAt: Date | string;
  eventSlug: string;
}): ActivityFeedItem | null {
  const category = categoryForEventName(input.name);
  if (!category) return null;
  const createdAt =
    typeof input.createdAt === 'string'
      ? input.createdAt
      : input.createdAt.toISOString();
  return {
    id: input.id,
    name: input.name,
    category,
    categoryLabel: ACTIVITY_CATEGORY_LABELS[category],
    summary: summarizeActivity(input.name, input.payload),
    href: buildActivityHref(
      input.eventSlug,
      category,
      input.payload,
      input.name
    ),
    actorType: input.actorType,
    actorId: input.actorId,
    createdAt,
  };
}
