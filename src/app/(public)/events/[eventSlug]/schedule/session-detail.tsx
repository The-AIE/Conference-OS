/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import {
  CalendarDays,
  Clock,
  ExternalLink,
  FileText,
  Lock,
  MapPin,
  Video,
} from 'lucide-react';
import { PersonAvatar } from '@/components/person-avatar';
import { slugify } from '@/lib/slug';
import { tzTimeWithZone } from '@/lib/format-time';
import {
  workshopMaterialKindLabel,
  type PublicWorkshopMaterial,
} from '@/lib/workshop-access';

/** One speaker row for public session detail (multi-speaker or primary). */
export interface ScheduleSessionSpeaker {
  name: string;
  title: string | null;
  company: string | null;
  /** SessionSpeaker.imageUrl or Session.speakerPhoto. */
  imageUrl: string | null;
  displayOrder?: number;
}

export interface ScheduleSessionDetail {
  id: string;
  title: string;
  description: string | null;
  speakerName: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  /** Primary Session.speakerPhoto; used when `speakers` is empty. */
  speakerPhoto?: string | null;
  /**
   * Multi-speaker rows (SessionSpeaker). When present and non-empty, each is
   * rendered with its own avatar; otherwise falls back to primary speaker*.
   */
  speakers?: ScheduleSessionSpeaker[];
  sessionType: string;
  startTime: string;
  endTime: string;
  roomName: string | null;
  trackName: string | null;
  trackColor: string | null;
  /** True when a VirtualSession row exists for this session. */
  hasVirtualSession?: boolean;
  /** Pre-projected materials (gated URLs already stripped server-side). */
  workshopMaterials?: PublicWorkshopMaterial[];
  /** Whether the viewer holds a non-cancelled event ticket. */
  hasTicketAccess?: boolean;
  /**
   * #784: register/buy destination for gated workshop materials.
   * Absolute HTTPS when third-party; relative /register when native.
   */
  ticketCtaHref?: string | null;
  ticketCtaExternal?: boolean;
}

/**
 * Prefer ordered SessionSpeaker rows; fall back to the denormalized primary
 * speaker fields on Session.
 */
export function resolveSessionSpeakers(
  session: Pick<
    ScheduleSessionDetail,
    | 'speakerName'
    | 'speakerTitle'
    | 'speakerCompany'
    | 'speakerPhoto'
    | 'speakers'
  >
): ScheduleSessionSpeaker[] {
  const multi = [...(session.speakers ?? [])]
    .filter((s) => s.name?.trim())
    .map((s) => ({
      name: s.name.trim(),
      title: s.title ?? null,
      company: s.company ?? null,
      imageUrl: s.imageUrl?.trim() || null,
      displayOrder: s.displayOrder ?? 0,
    }))
    .sort(
      (a, b) =>
        a.displayOrder - b.displayOrder || a.name.localeCompare(b.name)
    );
  if (multi.length > 0) return multi;

  const name = session.speakerName?.trim();
  if (!name) return [];
  return [
    {
      name,
      title: session.speakerTitle ?? null,
      company: session.speakerCompany ?? null,
      imageUrl: session.speakerPhoto?.trim() || null,
      displayOrder: 0,
    },
  ];
}

interface SessionDetailProps {
  eventSlug: string;
  session: ScheduleSessionDetail;
  timezone: string;
  headingLevel?: 1 | 2 | 3;
  compact?: boolean;
  showFullDetailLink?: boolean;
}

export function sessionDayLabel(startTime: string, timezone: string) {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: timezone,
  }).format(new Date(startTime));
}

export function sessionDayKey(startTime: string, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: timezone,
  }).formatToParts(new Date(startTime));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function SessionDetail({
  eventSlug,
  session,
  timezone,
  headingLevel = 2,
  compact = false,
  showFullDetailLink = false,
}: SessionDetailProps) {
  const Heading = headingLevel === 1 ? 'h1' : headingLevel === 2 ? 'h2' : 'h3';
  const speakers = resolveSessionSpeakers(session);
  const avatarClass = compact
    ? 'h-10 w-10 text-xs ring-1 ring-gray-200'
    : 'h-12 w-12 text-sm ring-1 ring-gray-200 sm:h-14 sm:w-14 sm:text-base';

  return (
    <div data-testid="session-detail" className={compact ? 'space-y-3' : 'space-y-6'}>
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {session.trackName && (
            <span
              className="rounded-full px-3 py-1 font-mono text-xs font-semibold text-white"
              style={{ backgroundColor: session.trackColor || '#307fe2' }}
            >
              {session.trackName}
            </span>
          )}
          <span className="rounded-full bg-gray-100 px-3 py-1 font-mono text-xs font-semibold text-gray-600">
            {session.sessionType.replaceAll('_', ' ')}
          </span>
        </div>
        <Heading className={compact ? 'text-lg font-bold text-gray-900' : 'text-3xl font-bold text-gray-900'}>
          {session.title}
        </Heading>
      </div>

      {speakers.length > 0 && (
        <ul
          data-testid="session-speakers"
          className={speakers.length > 1 ? 'space-y-3' : undefined}
        >
          {speakers.map((speaker) => {
            const subtitle = [speaker.title, speaker.company]
              .filter(Boolean)
              .join(' at ');
            return (
              <li
                key={`${speaker.displayOrder ?? 0}-${speaker.name}`}
                className="flex items-start gap-3 text-sm text-gray-700"
                data-testid="session-speaker"
              >
                <PersonAvatar
                  name={speaker.name}
                  uploadedAvatarUrl={speaker.imageUrl}
                  className={avatarClass}
                  loading={compact ? 'lazy' : 'eager'}
                />
                <div className="min-w-0">
                  <Link
                    href={`/events/${eventSlug}/speakers/${slugify(speaker.name)}`}
                    className="font-semibold text-gray-900 hover:text-nebula-600 hover:underline"
                  >
                    {speaker.name}
                  </Link>
                  {subtitle && <p className="text-gray-500">{subtitle}</p>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <dl className={`grid gap-3 text-sm text-gray-600 ${compact ? '' : 'sm:grid-cols-3'}`}>
        <div className="flex items-start gap-2">
          <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
          <div>
            <dt className="sr-only">Day</dt>
            <dd>{sessionDayLabel(session.startTime, timezone)}</dd>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
          <div>
            <dt className="sr-only">Time</dt>
            <dd>
              {tzTimeWithZone(session.startTime, timezone)}
              {' – '}
              {tzTimeWithZone(session.endTime, timezone)}
            </dd>
          </div>
        </div>
        {session.roomName && (
          <div className="flex items-start gap-2">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
            <div>
              <dt className="sr-only">Room</dt>
              <dd>{session.roomName}</dd>
            </div>
          </div>
        )}
      </dl>

      {session.description && (
        <div
          className={
            compact
              ? 'line-clamp-4 text-sm text-gray-600 whitespace-pre-wrap'
              : 'text-base leading-7 text-gray-700 whitespace-pre-wrap'
          }
        >
          {session.description}
        </div>
      )}

      {!compact &&
        session.sessionType === 'WORKSHOP' &&
        (session.workshopMaterials?.length ?? 0) > 0 && (
          <WorkshopMaterialsSection
            eventSlug={eventSlug}
            materials={session.workshopMaterials ?? []}
            hasTicketAccess={session.hasTicketAccess === true}
            ticketCtaHref={session.ticketCtaHref}
            ticketCtaExternal={session.ticketCtaExternal}
          />
        )}

      <div className="flex flex-wrap gap-2">
        {session.hasVirtualSession && (
          <Link
            href={`/events/${eventSlug}/virtual/${session.id}`}
            className="inline-flex items-center gap-1.5 rounded-full bg-rocket-500 px-4 py-2 text-sm font-semibold text-white hover:bg-rocket-600"
          >
            <Video className="h-4 w-4" />
            Join virtually
          </Link>
        )}
        {showFullDetailLink && (
          <Link
            href={`/events/${eventSlug}/schedule/${session.id}`}
            className="inline-flex rounded-full bg-nebula-500 px-4 py-2 text-sm font-semibold text-white hover:bg-nebula-600"
          >
            Open full session page
          </Link>
        )}
      </div>
    </div>
  );
}

function WorkshopMaterialsSection({
  eventSlug,
  materials,
  hasTicketAccess,
  ticketCtaHref,
  ticketCtaExternal,
}: {
  eventSlug: string;
  materials: PublicWorkshopMaterial[];
  hasTicketAccess: boolean;
  ticketCtaHref?: string | null;
  ticketCtaExternal?: boolean;
}) {
  const publicMaterials = materials.filter((m) => !m.isGated);
  const gatedMaterials = materials.filter((m) => m.isGated);
  const showGatedLocked = gatedMaterials.length > 0 && !hasTicketAccess;
  const unlockedGated = hasTicketAccess ? gatedMaterials : [];

  return (
    <section
      data-testid="workshop-materials"
      aria-labelledby="workshop-materials-heading"
      className="rounded-xl border border-gray-200 bg-gray-50 p-5 sm:p-6"
    >
      <div className="mb-4 flex items-center gap-2">
        <FileText className="h-5 w-5 text-nebula-600" aria-hidden="true" />
        <h2
          id="workshop-materials-heading"
          className="text-lg font-bold text-gray-900"
        >
          Workshop materials
        </h2>
      </div>

      {publicMaterials.length > 0 && (
        <ul className="space-y-3">
          {publicMaterials.map((material) => (
            <WorkshopMaterialItem key={material.id} material={material} />
          ))}
        </ul>
      )}

      {unlockedGated.length > 0 && (
        <ul className={`space-y-3 ${publicMaterials.length > 0 ? 'mt-3' : ''}`}>
          {unlockedGated.map((material) => (
            <WorkshopMaterialItem key={material.id} material={material} />
          ))}
        </ul>
      )}

      {showGatedLocked && (
        <div
          data-testid="workshop-materials-locked"
          className={`${publicMaterials.length > 0 ? 'mt-4' : ''} rounded-lg border border-dashed border-nebula-300 bg-white p-4`}
        >
          <div className="flex items-start gap-3">
            <Lock
              className="mt-0.5 h-5 w-5 shrink-0 text-nebula-600"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-gray-900">
                Ticket holders unlock additional materials
              </p>
              <p className="mt-1 text-sm text-gray-600">
                {gatedMaterials.length === 1
                  ? '1 item is reserved for registered attendees.'
                  : `${gatedMaterials.length} items are reserved for registered attendees.`}
              </p>
              <ul className="mt-3 space-y-1.5 text-sm text-gray-700">
                {gatedMaterials.map((material) => (
                  <li key={material.id} className="flex items-center gap-2">
                    <span className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-gray-500">
                      {workshopMaterialKindLabel(material.kind)}
                    </span>
                    <span className="truncate font-medium">{material.title}</span>
                  </li>
                ))}
              </ul>
              {ticketCtaHref ? (
                ticketCtaExternal ? (
                  <a
                    href={ticketCtaHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-nebula-500 px-4 py-2 text-sm font-semibold text-white hover:bg-nebula-600"
                  >
                    Register / buy a ticket to unlock workshop materials
                  </a>
                ) : (
                  <Link
                    href={ticketCtaHref}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-nebula-500 px-4 py-2 text-sm font-semibold text-white hover:bg-nebula-600"
                  >
                    Register / buy a ticket to unlock workshop materials
                  </Link>
                )
              ) : (
                <Link
                  href={`/events/${eventSlug}/register`}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-nebula-500 px-4 py-2 text-sm font-semibold text-white hover:bg-nebula-600"
                >
                  Register / buy a ticket to unlock workshop materials
                </Link>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function WorkshopMaterialItem({
  material,
}: {
  material: PublicWorkshopMaterial;
}) {
  return (
    <li className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="rounded bg-gray-100 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-gray-600">
              {workshopMaterialKindLabel(material.kind)}
            </span>
            {material.isGated && (
              <span className="rounded bg-nebula-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-nebula-700">
                Ticket holders
              </span>
            )}
          </div>
          <p className="font-semibold text-gray-900">{material.title}</p>
          {material.description && (
            <p className="mt-1 text-sm text-gray-600 whitespace-pre-wrap">
              {material.description}
            </p>
          )}
        </div>
        {material.url && (
          <a
            href={material.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-nebula-200 bg-nebula-50 px-3 py-1.5 text-sm font-semibold text-nebula-700 hover:bg-nebula-100"
          >
            Open
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        )}
      </div>
    </li>
  );
}
