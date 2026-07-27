/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Virtual sessions — link-only mode (#786).
 *
 * Product decision (1.0 / workstream B): virtual is a **link plus an import**,
 * not an in-app player. The public session page shows one clear external
 * registration/join CTA (or a recording CTA when the session/event is over).
 * No embedded player, no in-app registration form, no attendance widgets.
 *
 * Storage: Event.features JSON (no schema). Flag key `virtual_link_only`.
 * **Default ON** when the flag is missing — opt out by setting it to false.
 * That inverts the usual Event.features "missing = off" rule on purpose:
 * shipping link-only is the privacy- and product-safe default for 1.0.
 */

import {
  parseEventFeatures,
  type EventFeatureSource,
} from '@/lib/event-features';
import {
  getWebinarProviderLabel,
  resolveVirtualSessionJoinUrl,
  resolveVirtualSessionRegistrationUrl,
  type VirtualSessionUrls,
} from '@/lib/webinar-providers';

/** Event.features key. Missing → link-only on; explicit false → legacy in-app. */
export const VIRTUAL_LINK_ONLY_FEATURE = 'virtual_link_only' as const;

export type VirtualLinkOnlyEvent = EventFeatureSource & {
  endDate?: Date | string | null;
  status?: string | null;
};

export type VirtualLinkOnlySession = VirtualSessionUrls & {
  status?: string | null;
  recordingUrl?: string | null;
};

export type VirtualLinkOnlyCtaKind =
  | 'register'
  | 'join'
  | 'recording'
  | 'ended'
  | 'cancelled'
  | 'event_closed'
  | 'unavailable';

export type VirtualLinkOnlyCta = {
  kind: VirtualLinkOnlyCtaKind;
  href: string | null;
  label: string;
  /** True when the CTA opens the external provider / recording (not in-app). */
  external: boolean;
};

function asDate(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Link-only mode for an event (1.0 default).
 * Explicit `features.virtual_link_only === false` restores the legacy
 * in-app registration / player surface.
 */
export function isVirtualLinkOnlyMode(
  event?: EventFeatureSource | null
): boolean {
  if (!event) return true;
  const map = parseEventFeatures(event.features);
  if (map[VIRTUAL_LINK_ONLY_FEATURE] === false) return false;
  return true;
}

/**
 * Closed / past event signal aligned with #745 assumptions:
 * - status COMPLETED or CANCELLED, or
 * - calendar endDate is in the past (end of that instant).
 *
 * `ticketSaleOpen === false` alone does **not** close the event (sales pause).
 */
export function isEventClosedForPublic(
  event: Pick<VirtualLinkOnlyEvent, 'endDate' | 'status'> | null | undefined,
  now: Date = new Date()
): boolean {
  if (!event) return false;
  const status = event.status?.trim().toUpperCase() ?? '';
  if (status === 'COMPLETED' || status === 'CANCELLED') return true;
  const end = asDate(event.endDate);
  if (end && end.getTime() < now.getTime()) return true;
  return false;
}

/** Session ended by VirtualSessionStatus or wall-clock end time. */
export function isVirtualSessionPast(
  session: {
    status?: string | null;
    endTime?: Date | string | null;
  },
  now: Date = new Date()
): boolean {
  const status = session.status?.trim().toUpperCase() ?? '';
  if (status === 'ENDED') return true;
  const end = asDate(session.endTime);
  if (end && end.getTime() < now.getTime()) return true;
  return false;
}

export function isVirtualSessionCancelled(session: {
  status?: string | null;
}): boolean {
  return session.status?.trim().toUpperCase() === 'CANCELLED';
}

/**
 * Best external registration/join URL for link-only CTAs.
 * Prefers registration, then join/watch resolution.
 */
export function resolveVirtualLinkOnlyHref(
  session: VirtualSessionUrls
): string | null {
  return (
    resolveVirtualSessionRegistrationUrl(session) ||
    resolveVirtualSessionJoinUrl(session)
  );
}

/**
 * Single public CTA for link-only mode. Pure — no I/O.
 *
 * Priority:
 * 1. Cancelled → cancelled (no href)
 * 2. Event closed or session past → recording if set, else ended/event_closed
 * 3. Live-ish (status LIVE or now inside session window) with distinct join → join
 * 4. Otherwise registration/join href → register (or join label when no registration)
 * 5. Missing URL → unavailable
 */
export function resolveVirtualLinkOnlyCta(input: {
  session: VirtualLinkOnlySession & {
    endTime?: Date | string | null;
    startTime?: Date | string | null;
  };
  event?: Pick<VirtualLinkOnlyEvent, 'endDate' | 'status'> | null;
  now?: Date;
}): VirtualLinkOnlyCta {
  const now = input.now ?? new Date();
  const session = input.session;
  const providerLabel = getWebinarProviderLabel(session.provider);

  if (isVirtualSessionCancelled(session)) {
    return {
      kind: 'cancelled',
      href: null,
      label: 'Session cancelled',
      external: false,
    };
  }

  const eventClosed = isEventClosedForPublic(input.event, now);
  const sessionPast = isVirtualSessionPast(
    { status: session.status, endTime: session.endTime },
    now
  );
  const recording = session.recordingUrl?.trim() || null;

  if (eventClosed || sessionPast) {
    if (recording) {
      return {
        kind: 'recording',
        href: recording,
        label: 'Watch recording',
        external: true,
      };
    }
    if (eventClosed && !sessionPast) {
      return {
        kind: 'event_closed',
        href: null,
        label: 'Event ended',
        external: false,
      };
    }
    return {
      kind: 'ended',
      href: null,
      label: 'Session ended',
      external: false,
    };
  }

  const registration = resolveVirtualSessionRegistrationUrl(session);
  const join = resolveVirtualSessionJoinUrl(session);
  const start = asDate(session.startTime);
  const end = asDate(session.endTime);
  const statusLive = session.status?.trim().toUpperCase() === 'LIVE';
  const inWindow =
    start != null &&
    end != null &&
    now.getTime() >= start.getTime() &&
    now.getTime() < end.getTime();
  const isLive = statusLive || inWindow;

  if (isLive && join && (!registration || join !== registration)) {
    return {
      kind: 'join',
      href: join,
      label: `Join on ${providerLabel}`,
      external: true,
    };
  }

  const href = registration || join;
  if (!href) {
    return {
      kind: 'unavailable',
      href: null,
      label: 'Link not set yet',
      external: false,
    };
  }

  if (registration) {
    return {
      kind: 'register',
      href: registration,
      label: `Register on ${providerLabel}`,
      external: true,
    };
  }

  return {
    kind: 'join',
    href,
    label: `Open ${providerLabel}`,
    external: true,
  };
}
