/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #444: QR / deep-link contact exchange for directory profiles.
 *
 * Opaque tokens (random, no PII) resolve to visibility-projected directory
 * cards. Tokens are event-scoped and regenerable without touching
 * AttendeeMessage history. Mutual connections (A→B and B→A) unlock
 * MUTUAL_ONLY contact policy for peer messaging.
 */

import { randomBytes } from 'node:crypto';
import {
  projectPublicDirectoryCard,
  type DirectoryProfileRecord,
  type DirectoryPublicCard,
  type RegistrationDirectorySource,
} from '@/lib/directory-profile';
import { publicAppUrl } from '@/lib/public-app-url';

/** base64url of 32 random bytes → 43 chars. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export function isDirectoryConnectTokenShape(token: string): boolean {
  return TOKEN_SHAPE.test(token);
}

export function issueDirectoryConnectToken(): string {
  return randomBytes(32).toString('base64url');
}

export function buildDirectoryConnectPath(
  eventSlug: string,
  rawToken: string
): string {
  return `/events/${eventSlug}/connect/${encodeURIComponent(rawToken)}`;
}

export function buildDirectoryConnectUrl(
  eventSlug: string,
  rawToken: string,
  appUrl?: string
): string {
  const path = buildDirectoryConnectPath(eventSlug, rawToken);
  if (appUrl) {
    const base = appUrl.replace(/\/$/, '');
    return `${base}${path}`;
  }
  return publicAppUrl(path);
}

// ─── Injectable DB surface ──────────────────────────────────────────────────

export type DirectoryConnectTokenRecord = {
  id: string;
  eventId: string;
  registrationId: string;
  token: string;
  active: boolean;
  revokedAt: Date | null;
  createdAt: Date;
};

export type DirectoryConnectionRecord = {
  id: string;
  eventId: string;
  fromRegistrationId: string;
  toRegistrationId: string;
  source: string;
  createdAt: Date;
};

export type DirectoryConnectDb = {
  directoryConnectToken: {
    findFirst: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, unknown>;
    }) => Promise<DirectoryConnectTokenRecord | null>;
    create: (args: {
      data: {
        eventId: string;
        registrationId: string;
        token: string;
        active?: boolean;
      };
    }) => Promise<DirectoryConnectTokenRecord>;
    updateMany: (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
  };
  directoryConnection: {
    findUnique: (args: {
      where: {
        eventId_fromRegistrationId_toRegistrationId: {
          eventId: string;
          fromRegistrationId: string;
          toRegistrationId: string;
        };
      };
    }) => Promise<DirectoryConnectionRecord | null>;
    findFirst: (args: {
      where: Record<string, unknown>;
    }) => Promise<DirectoryConnectionRecord | null>;
    create: (args: {
      data: {
        eventId: string;
        fromRegistrationId: string;
        toRegistrationId: string;
        source?: string;
      };
    }) => Promise<DirectoryConnectionRecord>;
  };
  directoryProfile: {
    findUnique: (args: {
      where: { registrationId: string };
    }) => Promise<DirectoryProfileRecord | null>;
  };
  registration: {
    findFirst: (args: {
      where: Record<string, unknown>;
      select?: Record<string, boolean>;
    }) => Promise<
      | (RegistrationDirectorySource & {
          status?: string;
          eventId?: string;
        })
      | null
    >;
  };
};

// ─── Token lifecycle ────────────────────────────────────────────────────────

/**
 * Get or create the owner's active connect token (raw opaque value stored so
 * the same QR can be re-displayed). Pass regenerate=true to rotate.
 */
export async function getOrCreateDisplayableConnectToken(
  db: DirectoryConnectDb,
  args: {
    eventId: string;
    eventSlug: string;
    registrationId: string;
    regenerate?: boolean;
  }
): Promise<{ token: string; connectUrl: string; connectPath: string }> {
  if (!args.regenerate) {
    const existing = await db.directoryConnectToken.findFirst({
      where: {
        eventId: args.eventId,
        registrationId: args.registrationId,
        active: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing && isDirectoryConnectTokenShape(existing.token)) {
      const connectPath = buildDirectoryConnectPath(
        args.eventSlug,
        existing.token
      );
      return {
        token: existing.token,
        connectPath,
        connectUrl: buildDirectoryConnectUrl(args.eventSlug, existing.token),
      };
    }
  }

  if (args.regenerate) {
    await db.directoryConnectToken.updateMany({
      where: {
        eventId: args.eventId,
        registrationId: args.registrationId,
        active: true,
      },
      data: { active: false, revokedAt: new Date() },
    });
  } else {
    // No usable active token — deactivate any partial/stale rows first.
    await db.directoryConnectToken.updateMany({
      where: {
        eventId: args.eventId,
        registrationId: args.registrationId,
        active: true,
      },
      data: { active: false, revokedAt: new Date() },
    });
  }

  const token = issueDirectoryConnectToken();
  await db.directoryConnectToken.create({
    data: {
      eventId: args.eventId,
      registrationId: args.registrationId,
      token,
      active: true,
    },
  });

  const connectPath = buildDirectoryConnectPath(args.eventSlug, token);
  return {
    token,
    connectPath,
    connectUrl: buildDirectoryConnectUrl(args.eventSlug, token),
  };
}

// ─── Resolve ────────────────────────────────────────────────────────────────

export type ResolveConnectTokenResult =
  | {
      ok: true;
      eventId: string;
      ownerRegistrationId: string;
      card: DirectoryPublicCard | null;
      profileVisible: boolean;
    }
  | { ok: false; error: string; code: string };

/**
 * Resolve an opaque connect token within an event. Wrong-event or inactive
 * tokens fail closed. Never returns email/phone.
 */
export async function resolveDirectoryConnectToken(
  db: DirectoryConnectDb,
  args: {
    eventId: string;
    rawToken: string;
    viewerRegistrationId?: string | null;
    viewerAreMutual?: boolean;
    /**
     * When false, skip profile lookup and card projection. Token validity
     * and owner availability still run. Defaults to true so existing
     * callers keep today's card. Anonymous and unregistered viewers pass
     * false so no profile-derived card is resolved.
     */
    projectCard?: boolean;
  }
): Promise<ResolveConnectTokenResult> {
  if (!isDirectoryConnectTokenShape(args.rawToken)) {
    return { ok: false, error: 'Invalid connect link', code: 'invalid_token' };
  }

  const tokenRow = await db.directoryConnectToken.findFirst({
    where: {
      eventId: args.eventId,
      token: args.rawToken,
      active: true,
    },
  });

  if (!tokenRow) {
    return {
      ok: false,
      error: 'This connect link is invalid or has been regenerated.',
      code: 'not_found',
    };
  }

  // Defense in depth: token row eventId must match path event (cross-event unusable).
  if (tokenRow.eventId !== args.eventId) {
    return {
      ok: false,
      error: 'This connect link is not valid for this event.',
      code: 'wrong_event',
    };
  }

  const projectCard = args.projectCard !== false;

  const registration = await db.registration.findFirst({
    where: {
      id: tokenRow.registrationId,
      eventId: args.eventId,
      status: 'CONFIRMED',
    },
    select: projectCard
      ? {
          id: true,
          eventId: true,
          firstName: true,
          lastName: true,
          organization: true,
          jobTitle: true,
          avatarUrl: true,
          xHandle: true,
          linkedinUrl: true,
        }
      : { id: true, eventId: true },
  });

  if (!registration) {
    return {
      ok: false,
      error: 'This attendee is not available.',
      code: 'owner_unavailable',
    };
  }

  if (!projectCard) {
    return {
      ok: true,
      eventId: args.eventId,
      ownerRegistrationId: registration.id,
      card: null,
      profileVisible: false,
    };
  }

  const profile = await db.directoryProfile.findUnique({
    where: { registrationId: registration.id },
  });

  let areMutual = args.viewerAreMutual === true;
  if (
    !areMutual &&
    args.viewerRegistrationId &&
    args.viewerRegistrationId !== registration.id
  ) {
    areMutual = await areMutualConnections(db, {
      eventId: args.eventId,
      aRegistrationId: args.viewerRegistrationId,
      bRegistrationId: registration.id,
    });
  }

  const card =
    profile && profile.visible
      ? projectPublicDirectoryCard(profile, registration, {
          viewerAreMutual: areMutual,
        })
      : null;

  return {
    ok: true,
    eventId: args.eventId,
    ownerRegistrationId: registration.id,
    card,
    profileVisible: profile?.visible === true,
  };
}

// ─── Connections ────────────────────────────────────────────────────────────

export async function areMutualConnections(
  db: Pick<DirectoryConnectDb, 'directoryConnection'>,
  args: {
    eventId: string;
    aRegistrationId: string;
    bRegistrationId: string;
  }
): Promise<boolean> {
  if (args.aRegistrationId === args.bRegistrationId) return false;

  const [aToB, bToA] = await Promise.all([
    db.directoryConnection.findUnique({
      where: {
        eventId_fromRegistrationId_toRegistrationId: {
          eventId: args.eventId,
          fromRegistrationId: args.aRegistrationId,
          toRegistrationId: args.bRegistrationId,
        },
      },
    }),
    db.directoryConnection.findUnique({
      where: {
        eventId_fromRegistrationId_toRegistrationId: {
          eventId: args.eventId,
          fromRegistrationId: args.bRegistrationId,
          toRegistrationId: args.aRegistrationId,
        },
      },
    }),
  ]);

  return Boolean(aToB && bToA);
}

export type CreateConnectionResult =
  | {
      ok: true;
      connection: DirectoryConnectionRecord;
      mutual: boolean;
      alreadyConnected: boolean;
    }
  | { ok: false; error: string; code: string };

/**
 * Record a directed connection from the scanner to the QR owner.
 * Mutual when the reverse edge already exists.
 */
export async function createDirectoryConnection(
  db: DirectoryConnectDb,
  args: {
    eventId: string;
    fromRegistrationId: string;
    toRegistrationId: string;
    source?: string;
  }
): Promise<CreateConnectionResult> {
  if (args.fromRegistrationId === args.toRegistrationId) {
    return {
      ok: false,
      error: 'You cannot connect with yourself.',
      code: 'self_connect',
    };
  }

  const existing = await db.directoryConnection.findUnique({
    where: {
      eventId_fromRegistrationId_toRegistrationId: {
        eventId: args.eventId,
        fromRegistrationId: args.fromRegistrationId,
        toRegistrationId: args.toRegistrationId,
      },
    },
  });

  if (existing) {
    const mutual = await areMutualConnections(db, {
      eventId: args.eventId,
      aRegistrationId: args.fromRegistrationId,
      bRegistrationId: args.toRegistrationId,
    });
    return {
      ok: true,
      connection: existing,
      mutual,
      alreadyConnected: true,
    };
  }

  const connection = await db.directoryConnection.create({
    data: {
      eventId: args.eventId,
      fromRegistrationId: args.fromRegistrationId,
      toRegistrationId: args.toRegistrationId,
      source: args.source ?? 'qr',
    },
  });

  const mutual = await areMutualConnections(db, {
    eventId: args.eventId,
    aRegistrationId: args.fromRegistrationId,
    bRegistrationId: args.toRegistrationId,
  });

  return {
    ok: true,
    connection,
    mutual,
    alreadyConnected: false,
  };
}

/**
 * Whether viewer already has a directed connection to target.
 */
export async function hasDirectedConnection(
  db: Pick<DirectoryConnectDb, 'directoryConnection'>,
  args: {
    eventId: string;
    fromRegistrationId: string;
    toRegistrationId: string;
  }
): Promise<boolean> {
  const row = await db.directoryConnection.findUnique({
    where: {
      eventId_fromRegistrationId_toRegistrationId: {
        eventId: args.eventId,
        fromRegistrationId: args.fromRegistrationId,
        toRegistrationId: args.toRegistrationId,
      },
    },
  });
  return Boolean(row);
}
