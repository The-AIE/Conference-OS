/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Beehiiv Community invite pipeline (#21).
 *
 * Flow: organizer inviteOnRegistration + event espEnabled → per-attendee
 * community consent (explicit CommPreference email×community optedIn) →
 * ensure Beehiiv subscriber (ESP sync when available) → community invite
 * via API (create_community_invite, source=segment when configured,
 * reminders on).
 *
 * Consent is fail-closed: missing preference row = opted_out (no PII to
 * Beehiiv). Registration does not yet capture community opt-in; until that
 * UX lands, invites skip as opted_out unless an explicit preference exists.
 *
 * Idempotent via DomainEvent `beehiiv.community.invite` keyed by registrationId.
 * Env-gated: missing BEEHIIV_API_KEY → no-op success (skipped). Capability
 * not_supported → no-op skipped (API not public yet). Never throws for
 * not_configured / not_supported.
 */

import type { PrismaClient } from "@prisma/client";
import {
  BEEHIIV_COMMUNITY_INTEGRATION_ID,
  communityConfigFromIntegration,
  parseBeehiivCommunityConfig,
  resolveCommunityPublicationId,
  type BeehiivCommunityConfig,
} from "@/lib/esp/beehiiv-community-config";
import {
  createBeehiivCommunityClient,
  type BeehiivCommunityClient,
  type BeehiivCommunityClientOptions,
} from "@/lib/esp/beehiiv-community";
import {
  isValidCommEmail,
  normalizeCommEmail,
  type CommPreferenceDb,
} from "@/lib/comm-preferences";
import { syncRegistration } from "@/lib/esp/sync";

export const COMMUNITY_INVITE_DOMAIN_EVENT = "beehiiv.community.invite";
export const COMMUNITY_INVITE_INNGEST_EVENT =
  "beehiiv/community.invite" as const;

export type CommunityInviteSkipReason =
  | "integration_disabled"
  | "invite_off"
  | "not_configured"
  | "not_supported"
  | "already_invited"
  | "no_email"
  | "registration_not_found"
  | "registration_not_confirmed"
  | "opted_out";

export type CommunityInviteResult =
  | {
      status: "invited";
      registrationId: string;
      email: string;
      inviteId?: string | null;
    }
  | {
      status: "skipped";
      reason: CommunityInviteSkipReason;
      registrationId?: string;
      message?: string;
    }
  | {
      status: "error";
      registrationId?: string;
      message: string;
    };

export type CommunityInviteStore = {
  eventIntegration: {
    findUnique: PrismaClient["eventIntegration"]["findUnique"];
  };
  registration: {
    findUnique: PrismaClient["registration"]["findUnique"];
  };
  domainEvent: {
    findFirst: PrismaClient["domainEvent"]["findFirst"];
    create: PrismaClient["domainEvent"]["create"];
  };
  /** Present on Prisma; used for fail-closed community consent. */
  commPreference?: CommPreferenceDb["commPreference"];
};

export type CommunityInviteDeps = {
  store: CommunityInviteStore;
  clientFactory?: (
    options: BeehiivCommunityClientOptions,
  ) => BeehiivCommunityClient;
  /** When true (default), attempt ESP syncRegistration before invite. */
  ensureSubscriber?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  /**
   * Optional pre-parsed config (tests). When omitted, loaded from
   * EventIntegration for the registration's event.
   */
  configOverride?: {
    enabled: boolean;
    config: BeehiivCommunityConfig;
  };
  /**
   * Override per-attendee community consent (tests). Default: require
   * explicit CommPreference email×community optedIn=true (fail-closed).
   */
  hasCommunityInviteConsent?: (email: string) => Promise<boolean>;
};

/**
 * Community invite requires **explicit** per-attendee opt-in on the existing
 * CommPreference topic (email × community). Unlike canSend (default
 * opted-in when no row), a missing row is treated as no consent so PII is
 * never sent without an affirmative preference.
 */
export async function hasExplicitCommunityInviteConsent(
  email: string,
  db: CommPreferenceDb,
): Promise<boolean> {
  if (!isValidCommEmail(email)) return false;
  const normalized = normalizeCommEmail(email);
  const row = await db.commPreference.findUnique({
    where: {
      email_channel_category: {
        email: normalized,
        channel: "email",
        category: "community",
      },
    },
    select: { optedIn: true },
  });
  return row?.optedIn === true;
}

async function resolveCommunityInviteConsent(
  email: string,
  deps: CommunityInviteDeps,
): Promise<boolean> {
  if (deps.hasCommunityInviteConsent) {
    return deps.hasCommunityInviteConsent(email);
  }
  if (!deps.store.commPreference) {
    // No preference surface → fail closed (do not transmit PII).
    return false;
  }
  return hasExplicitCommunityInviteConsent(email, {
    commPreference: deps.store.commPreference,
  });
}

async function loadIntegrationConfig(
  store: CommunityInviteStore,
  eventId: string,
): Promise<{ enabled: boolean; config: BeehiivCommunityConfig }> {
  const row = await store.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId,
        integrationId: BEEHIIV_COMMUNITY_INTEGRATION_ID,
      },
    },
    select: { enabled: true, config: true },
  });
  return communityConfigFromIntegration(row);
}

async function alreadyInvited(
  store: CommunityInviteStore,
  registrationId: string,
  eventId: string,
): Promise<boolean> {
  const existing = await store.domainEvent.findFirst({
    where: {
      eventId,
      name: COMMUNITY_INVITE_DOMAIN_EVENT,
      // Payload JSON contains registrationId — Prisma JSON path filter.
      payload: {
        path: ["registrationId"],
        equals: registrationId,
      },
    },
    select: { id: true },
  });
  return Boolean(existing);
}

/**
 * Invite a single registration to the Beehiiv community.
 * Safe to call repeatedly — DomainEvent provides idempotency.
 */
export async function inviteRegistrationToCommunity(
  registrationId: string,
  deps: CommunityInviteDeps,
): Promise<CommunityInviteResult> {
  const env = deps.env ?? process.env;
  const clientFactory = deps.clientFactory ?? createBeehiivCommunityClient;
  const ensureSubscriber = deps.ensureSubscriber !== false;

  const registration = await deps.store.registration.findUnique({
    where: { id: registrationId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      status: true,
      eventId: true,
      event: {
        select: {
          id: true,
          slug: true,
          espEnabled: true,
          espProvider: true,
        },
      },
    },
  });

  if (!registration) {
    return {
      status: "skipped",
      reason: "registration_not_found",
      registrationId,
    };
  }

  if (
    registration.status !== "CONFIRMED" &&
    registration.status !== "CHECKED_IN"
  ) {
    return {
      status: "skipped",
      reason: "registration_not_confirmed",
      registrationId,
      message: `Status ${registration.status} is not invite-eligible`,
    };
  }

  const email = registration.email?.trim().toLowerCase();
  if (!email) {
    return {
      status: "skipped",
      reason: "no_email",
      registrationId,
    };
  }

  const { enabled, config } =
    deps.configOverride ??
    (await loadIntegrationConfig(deps.store, registration.eventId));

  if (!enabled) {
    return {
      status: "skipped",
      reason: "integration_disabled",
      registrationId,
    };
  }

  if (!config.inviteOnRegistration) {
    return {
      status: "skipped",
      reason: "invite_off",
      registrationId,
    };
  }

  // Community invite is an ESP side-effect — never send PII when ESP is off.
  if (!registration.event.espEnabled) {
    return {
      status: "skipped",
      reason: "integration_disabled",
      registrationId,
      message: "Event ESP is disabled — community invite skipped",
    };
  }

  if (await alreadyInvited(deps.store, registration.id, registration.eventId)) {
    return {
      status: "skipped",
      reason: "already_invited",
      registrationId,
    };
  }

  // Per-attendee OPT-IN (#21). Fail closed before any Beehiiv network call.
  const consented = await resolveCommunityInviteConsent(email, deps);
  if (!consented) {
    return {
      status: "skipped",
      reason: "opted_out",
      registrationId,
      message:
        "No explicit email×community CommPreference opt-in — community invite skipped",
    };
  }

  const publicationId = resolveCommunityPublicationId(config, env);
  const client = clientFactory({
    env,
    publicationId,
  });

  if (client.getStatus() === "not_configured") {
    return {
      status: "skipped",
      reason: "not_configured",
      registrationId,
      message:
        "BEEHIIV_API_KEY unset or publication id missing — community invite no-op",
    };
  }

  // Ensure subscriber exists when ESP is Beehiiv (best-effort; never blocks invite).
  if (
    ensureSubscriber &&
    registration.event.espProvider === "BEEHIIV"
  ) {
    try {
      await syncRegistration(registration.id);
    } catch {
      // Subscriber sync is best-effort; invite may still succeed by email.
    }
  }

  const inviteResult = await client.createCommunityInvite({
    email,
    firstName: registration.firstName,
    lastName: registration.lastName,
    segmentId: config.segmentId,
    sendReminder: true,
    message: config.codeOfConductUrl
      ? `Welcome — please review our Code of Conduct: ${config.codeOfConductUrl}`
      : undefined,
    sourceKey: `registration:${registration.id}`,
  });

  if (inviteResult.status === "not_configured") {
    return {
      status: "skipped",
      reason: "not_configured",
      registrationId,
      message: inviteResult.message,
    };
  }

  if (inviteResult.status === "not_supported") {
    return {
      status: "skipped",
      reason: "not_supported",
      registrationId,
      message: inviteResult.message,
    };
  }

  if (inviteResult.status === "error") {
    return {
      status: "error",
      registrationId,
      message: inviteResult.message,
    };
  }

  // Record success for idempotency before returning.
  await deps.store.domainEvent.create({
    data: {
      eventId: registration.eventId,
      name: COMMUNITY_INVITE_DOMAIN_EVENT,
      actorType: "SYSTEM",
      actorId: null,
      dispatchedAt: new Date(),
      payload: {
        registrationId: registration.id,
        email,
        inviteId: inviteResult.data.inviteId ?? null,
        publicationId: publicationId ?? null,
        segmentId: config.segmentId,
        source: config.segmentId ? "segment" : "email",
        reminders: true,
      },
    },
  });

  return {
    status: "invited",
    registrationId: registration.id,
    email,
    inviteId: inviteResult.data.inviteId,
  };
}

/**
 * Batch invite for speakers + roster attendees (confirmed registrations).
 * Speakers are included when they also have a confirmed registration email.
 */
export async function inviteEventRosterToCommunity(
  eventId: string,
  deps: CommunityInviteDeps & {
    store: CommunityInviteStore & {
      registration: {
        findUnique: PrismaClient["registration"]["findUnique"];
        findMany: PrismaClient["registration"]["findMany"];
      };
    };
  },
): Promise<{
  invited: number;
  skipped: number;
  errors: number;
  results: CommunityInviteResult[];
}> {
  const regs = await deps.store.registration.findMany({
    where: {
      eventId,
      status: { in: ["CONFIRMED", "CHECKED_IN"] },
    },
    select: { id: true },
    take: 5_000,
  });

  const results: CommunityInviteResult[] = [];
  let invited = 0;
  let skipped = 0;
  let errors = 0;

  for (const reg of regs) {
    const result = await inviteRegistrationToCommunity(reg.id, deps);
    results.push(result);
    if (result.status === "invited") invited += 1;
    else if (result.status === "skipped") skipped += 1;
    else errors += 1;
  }

  return { invited, skipped, errors, results };
}

/** Pure helper for tests: should we enqueue invite after registration confirm? */
export function shouldEnqueueCommunityInvite(input: {
  integrationEnabled: boolean;
  config: unknown;
  registrationStatus: string;
  /** When false, never enqueue (ESP off → no community PII path). */
  espEnabled?: boolean;
}): boolean {
  if (!input.integrationEnabled) return false;
  if (input.espEnabled === false) return false;
  if (
    input.registrationStatus !== "CONFIRMED" &&
    input.registrationStatus !== "CHECKED_IN"
  ) {
    return false;
  }
  return parseBeehiivCommunityConfig(input.config).inviteOnRegistration;
}
