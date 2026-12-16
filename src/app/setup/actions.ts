"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { AppError } from '@/lib/errors';
import { createLogger } from "@/lib/logger";
import { revalidatePath } from "next/cache";
import { createClerkClient } from "@clerk/backend";
import { auth } from "@clerk/nextjs/server";
import { requireAdmin, requireAuth } from "@/lib/auth";
import { requireAuthorized } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { withSerializableRetry, SERIALIZABLE_CONFLICT } from "@/lib/prisma-retry";
import { ensureSponsorDealPipeline } from "@/lib/crm/ensure-sponsor-pipeline";
import { EULA_VERSION, isEulaAcceptanceSatisfied } from "@/lib/legal/eula";
import {
  hasAcceptedEulaVersion,
  recordEulaAcceptance,
} from "@/lib/legal/eula-acceptance";
import {
  hasAdminClaimMarker,
  releaseAdminClaimIfOwner,
  tryClaimAdminSlot,
} from "@/lib/setup/admin-claim";
import {
  computeFirstRunStep,
  defaultEventEndDate,
  buildSlugCandidates,
  type FirstRunStep,
} from "@/lib/setup/first-run";
import {
  runHardeningPass,
  type HardeningReport,
} from "@/lib/hardening";
import {
  normalizeOrganizationInput,
  validateOrganizationInput,
  type OrganizationFieldErrors,
} from "@/lib/organization";
import {
  FEATURE_FLAGS,
  mergeEventFeatures,
  type FeatureFlag,
} from "@/lib/event-features";
import { getThemePreset, type ThemePresetId } from "@/lib/theme";
import { slugify } from "@/lib/slug";
import { createEvent as createEventAction } from "@/app/(admin)/organizer/events/new/actions";

const log = createLogger("setup-actions");

const clerk = createClerkClient({
  secretKey: process.env.CLERK_SECRET_KEY!,
});

export type ClaimAdminRoleInput = {
  /**
   * Explicit checkbox confirmation from the setup UI. Server-side gate still
   * verifies this (or an existing EulaAcceptance for EULA_VERSION).
   */
  eulaAccepted?: boolean;
};

/**
 * Whether any Clerk user already has publicMetadata.role === "admin".
 * Used as a defense-in-depth check for pre-migration installs that may have
 * an admin without an AdminClaim row.
 */
async function checkClerkAdminExists(
  excludeUserId?: string
): Promise<boolean> {
  let offset = 0;
  const limit = 100;

  while (true) {
    const { data: users } = await clerk.users.getUserList({
      limit,
      offset,
    });

    if (users.length === 0) break;

    const adminUser = users.find((u) => {
      if (excludeUserId && u.id === excludeUserId) return false;
      return (u.publicMetadata as Record<string, unknown>)?.role === "admin";
    });

    if (adminUser) return true;

    if (users.length < limit) break;
    offset += limit;
  }

  return false;
}

/**
 * Treat either the atomic database claim marker or a legacy Clerk admin as completed setup.
 * Internal gates call this helper rather than recursively invoking the exported server action.
 */
async function adminExistsNow(excludeUserId?: string): Promise<boolean> {
  if (await hasAdminClaimMarker()) return true;
  return checkClerkAdminExists(excludeUserId);
}

/**
 * Whether an admin already exists. Signed-in callers may ask during first
 * run (no admin yet). After setup, only an organizer admin may ask.
 * requireAuth is the straight-line allowlisted gate; assertFirstRunOrAdmin
 * is the setup policy. Never requireSiteAdmin — no admin exists yet on the
 * first-run path.
 */
export async function checkAdminExists(): Promise<boolean> {
  await requireAuth();
  await assertFirstRunOrAdmin();
  return adminExistsNow();
}

/**
 * Whether the current EULA version already has a recorded acceptance.
 * Used by the setup UI to avoid re-blocking when re-running setup after
 * acceptance (idempotent for EULA_VERSION).
 */
export async function hasAcceptedCurrentEula(): Promise<boolean> {
  // requireAuth is the straight-line allowlisted gate. The setup policy is
  // assertFirstRunOrAdmin: a signed-in caller while no admin exists,
  // otherwise organizer:admin. That helper is not on the checker allowlist.
  await requireAuth();
  await assertFirstRunOrAdmin();
  return hasAcceptedEulaVersion(EULA_VERSION);
}

/**
 * Return a report-only hardening assessment for signed-in callers during first run or authorized
 * organizer admins after setup. Service reachability remains npm run bootstrap, and unauthorized
 * callers receive no partial report.
 */
export async function getSetupHardeningReport(): Promise<HardeningReport> {
  // requireAuth is the straight-line allowlisted gate. The setup policy is
  // assertFirstRunOrAdmin: a signed-in caller while no admin exists,
  // otherwise organizer:admin.
  await requireAuth();
  await assertFirstRunOrAdmin();
  return runHardeningPass({
    applyFixes: false,
    forceProduction:
      process.env.VERCEL_ENV === "production" ||
      process.env.NEXT_PUBLIC_APP_ENV === "production",
  });
}

/**
 * Allow signed-in users through the shared /setup wizard gate only while no admin exists;
 * afterward, require organizer-admin authorization as on /organizer/admin/hardening. Sharing this
 * decision across reads and writes prevents stale setup tabs from exposing or mutating protected
 * state.
 */
async function assertFirstRunOrAdmin(): Promise<void> {
  const { userId } = await auth();
  if (userId) {
    const adminExists = await adminExistsNow();
    if (!adminExists) {
      return;
    }
  }
  // Unsigned, or setup already complete: require organizer admin.
  // requireAuthorized redirects (fail-closed); never fall through.
  await requireAuthorized("organizer:admin");
}

/**
 * Recompute wizard progress on every call so concurrent tabs and slow sessions cannot rely on stale
 * setup state.
 */
export interface FirstRunStatus {
  step: FirstRunStep;
  adminExists: boolean;
  organization: { name: string; tagline: string | null; logoUrl: string | null } | null;
  eventCount: number;
  firstEvent: { id: string; slug: string; name: string } | null;
}

export async function getFirstRunStatus(): Promise<FirstRunStatus> {
  await requireAuth();
  await assertFirstRunOrAdmin();

  const [adminExists, organization, eventCount, firstEvent] = await Promise.all([
    // The exported checkAdminExists action re-enters this same gate.
    // The status read uses the internal helper so it does not recurse.
    adminExistsNow(),
    prisma.organization.findFirst({
      select: { name: true, tagline: true, logoUrl: true },
    }),
    prisma.event.count(),
    prisma.event.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true, slug: true, name: true },
    }),
  ]);

  const step = computeFirstRunStep({
    adminExists,
    hasOrgIdentity: Boolean(organization?.name),
    eventCount,
  });

  return { step, adminExists, organization, eventCount, firstEvent };
}

export type SaveFirstRunOrgIdentityInput = {
  name: string;
  tagline?: string;
  logoUrl?: string;
};

export type SaveFirstRunOrgIdentityResult =
  | { ok: true }
  | { ok: false; errors?: OrganizationFieldErrors; message?: string; code?: "ERR_API_006"; status?: 409 };

/**
 * Step 2 of the first-run wizard: org identity (name, tagline, logo).
 * Admin-only, like the event and feature-flag steps: this is a persisted
 * write to the singleton the public homepage renders, and the wizard now
 * runs the admin claim first (see computeFirstRunStep) so there is always
 * an admin by the time this is reachable. Writes ONLY these three fields on
 * the Organization singleton — deliberately narrower than the full
 * site-admin branding form
 * (src/app/(admin)/organizer/organization/actions.ts's saveOrganization),
 * which stays the place for the rest of the branding fields later. Reuses
 * that module's own validation/normalization so the two forms can never
 * disagree about what a valid name/logo URL looks like.
 */
export async function saveFirstRunOrgIdentity(
  input: SaveFirstRunOrgIdentityInput
): Promise<SaveFirstRunOrgIdentityResult> {
  await requireAdmin();

  const formInput = {
    name: input.name,
    tagline: input.tagline ?? "",
    logoUrl: input.logoUrl ?? "",
  };
  const errors = validateOrganizationInput(formInput);
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  const data = normalizeOrganizationInput(formInput);

  try {
    // Organization is a singleton with no DB-level uniqueness constraint of
    // its own (it's identified by "the only row", not a natural key), so a
    // plain find-then-create-or-update is racy under concurrent first
    // saves — two requests can each observe no row and both create one.
    // withSerializableRetry (src/lib/prisma-retry.ts, already used for
    // exactly this "read, decide, write" shape elsewhere in this codebase)
    // makes Postgres itself detect and reject the losing concurrent
    // transaction instead of silently producing two Organization rows.
    await withSerializableRetry(async (tx) => {
      const existing = await tx.organization.findFirst({ select: { id: true } });
      if (existing) {
        await tx.organization.update({ where: { id: existing.id }, data });
      } else {
        const created = await tx.organization.create({
          data: { ...data, name: data.name ?? "ConferenceOS" },
        });
        await ensureSponsorDealPipeline(tx, created.id);
      }
    }, { exhaustion: "typed" });
  } catch (error) {
    if (error instanceof AppError && error.code === 'ERR_API_006') return { ok: false, code: SERIALIZABLE_CONFLICT.code, status: SERIALIZABLE_CONFLICT.status, message: SERIALIZABLE_CONFLICT.error };
    const code = (error as { code?: string })?.code;
    if (code === "P2021") {
      return {
        ok: false,
        message:
          "The Organization table does not exist yet. Apply the pending database migration, then try again.",
      };
    }
    throw error;
  }

  revalidatePath("/");
  return { ok: true };
}

export type CreateFirstRunEventInput = {
  name: string;
  /** ISO date string from a <input type="date"> field. */
  startDate: string;
  themePresetId?: ThemePresetId;
};

export type CreateFirstRunEventResult =
  | { success: true; eventId: string; slug: string }
  | { success: false; error: string };

/**
 * Step 3 of the first-run wizard: quick-create the first event. Requires an
 * admin to already exist (steps run in order: admin claim, then org
 * identity, then this) — reuses the same `createEvent` action the full
 * "New event" form uses (src/app/(admin)/organizer/events/new/actions.ts)
 * rather than re-implementing slug uniqueness/validation, then layers on:
 * an auto-generated, deduped slug (quick-create asks for a name only, not a
 * slug), a default one-day end date, and — since Event, not Organization,
 * is what actually carries the theme columns (see src/lib/theme.ts) — the
 * chosen branding theme preset applied to the newly created event.
 */
export async function createFirstRunEvent(
  input: CreateFirstRunEventInput
): Promise<CreateFirstRunEventResult> {
  await requireAdmin();

  const name = input.name?.trim();
  if (!name) {
    return { success: false, error: "Event name is required." };
  }
  const startDate = new Date(input.startDate);
  if (Number.isNaN(startDate.getTime())) {
    return { success: false, error: "Enter a valid start date." };
  }
  const endDate = defaultEventEndDate(startDate);

  const base = slugify(name);
  let slug: string | null = null;
  for (const candidate of buildSlugCandidates(base)) {
    const taken = await prisma.event.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!taken) {
      slug = candidate;
      break;
    }
  }
  if (!slug) {
    return {
      success: false,
      error: "Could not generate a unique event URL. Try a different name.",
    };
  }

  const result = await createEventAction({
    name,
    slug,
    startDate,
    endDate,
    status: "DRAFT",
  });
  if (!result.success || !result.eventId) {
    return { success: false, error: result.error ?? "Failed to create event." };
  }

  if (input.themePresetId) {
    const preset = getThemePreset(input.themePresetId);
    if (preset) {
      // The event itself was already created successfully above — that's
      // the outcome that matters. Theme is cosmetic and editable later from
      // the event's own settings, so a failure here is logged and swallowed
      // rather than turning a successful event creation into a reported
      // failure (the caller would otherwise see `success: false` for an
      // event that, in fact, now exists).
      try {
        await prisma.event.update({
          where: { id: result.eventId },
          data: {
            themePrimaryColor: preset.themePrimaryColor,
            themeAccentColor: preset.themeAccentColor,
            themeDarkBg: preset.themeDarkBg,
            themeFont: preset.themeFont,
            themeButtonStyle: preset.themeButtonStyle,
          },
        });
      } catch (error) {
        log.error(`[createFirstRunEvent] Event ${result.eventId} created, but applying theme preset "${input.themePresetId}" failed:`, error);
      }
    }
  }

  revalidatePath("/organizer/events");
  return { success: true, eventId: result.eventId, slug };
}

export type SaveFirstRunFeatureFlagsResult =
  | { success: true }
  | { success: false; error: string };

/**
 * Step 5 of the first-run wizard: an initial set of product feature flags
 * for the just-created event (src/lib/event-features.ts). Only known
 * `FEATURE_FLAGS` keys are ever written — an unrecognized key in the input
 * is silently dropped rather than passed through, so a stale/hostile client
 * can never smuggle an arbitrary key into `Event.features` (matching the
 * reconstruct-don't-preserve pattern this campaign's review chains have
 * landed on repeatedly for JSON config fields).
 */
export async function saveFirstRunFeatureFlags(
  eventId: string,
  flags: Partial<Record<FeatureFlag, boolean>>
): Promise<SaveFirstRunFeatureFlagsResult> {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, features: true },
  });
  if (!event) {
    return { success: false, error: "Event not found." };
  }

  const patch: Record<string, boolean> = {};
  for (const flag of FEATURE_FLAGS) {
    if (typeof flags[flag] === "boolean") {
      patch[flag] = flags[flag] as boolean;
    }
  }

  const merged = mergeEventFeatures(event.features, patch);
  await prisma.event.update({
    where: { id: eventId },
    data: { features: merged },
  });

  revalidatePath(`/organizer/events/${event.slug}`);
  return { success: true };
}

/**
 * Allow the first signed-in caller to claim admin only after accepting the current EULA or
 * verifying its existing acceptance. The unique AdminClaim insert selects the sole caller allowed
 * to update Clerk metadata, preventing concurrent claimants from both becoming admins.
 */
export async function claimAdminRole(
  input: ClaimAdminRoleInput = {}
): Promise<{ success: true } | { success: false; error: string }> {
  // requireAuth is the straight-line allowlisted gate. assertFirstRunOrAdmin
  // is not used here: once a claim row exists that helper demands
  // organizer:admin, which the losing racer is not, so they would never
  // reach the atomic slot's "already taken" result. The slot is the
  // one-winner control. Any signed-in caller may attempt the claim; the
  // unique AdminClaim row refuses the rest before Clerk metadata is written.
  await requireAuth();
  const { userId } = await auth();
  if (!userId) {
    return { success: false, error: "You must be signed in." };
  }

  const alreadyAcceptedCurrentVersion = await hasAcceptedEulaVersion(
    EULA_VERSION
  );
  const acceptedInRequest = Boolean(input.eulaAccepted);

  if (
    !isEulaAcceptanceSatisfied({
      alreadyAcceptedCurrentVersion,
      acceptedInRequest,
    })
  ) {
    return {
      success: false,
      error:
        "You must accept the license and operator terms to complete setup.",
    };
  }

  // Atomic claim — unique AdminClaim.claimKey enforces single winner.
  const slot = await tryClaimAdminSlot(userId);
  if (slot.outcome === "taken") {
    return {
      success: false,
      error:
        "An admin user already exists. Contact your administrator for access.",
    };
  }

  // Check for legacy Clerk admins even when no database claim marker exists. Release a newly acquired
  // marker when another admin is found so later operator cleanup can support a legitimate reclaim.
  const otherClerkAdmin = await checkClerkAdminExists(userId);
  if (otherClerkAdmin) {
    if (slot.outcome === "claimed") {
      await releaseAdminClaimIfOwner(userId);
    }
    return {
      success: false,
      error:
        "An admin user already exists. Contact your administrator for access.",
    };
  }

  // Record acceptance only when this request is the first for the version.
  if (!alreadyAcceptedCurrentVersion) {
    let acceptedByEmail: string | undefined;
    try {
      const user = await clerk.users.getUser(userId);
      const primary = user.emailAddresses.find(
        (e) => e.id === user.primaryEmailAddressId
      );
      acceptedByEmail = primary?.emailAddress;
    } catch {
      // Email is optional on the ledger; continue without it.
    }

    await recordEulaAcceptance({
      acceptedByClerkId: userId,
      acceptedByEmail,
    });
  }

  // Set the current user as admin (only after winning the atomic claim).
  await clerk.users.updateUserMetadata(userId, {
    publicMetadata: { role: "admin" },
  });

  await prisma.auditLog.create({
    data: {
      actorType: "HUMAN",
      actorId: userId,
      action: "admin.claim_first_run",
      entityType: "User",
      entityId: userId,
      diff: {
        role: "admin",
        eulaVersion: EULA_VERSION,
        eulaAcceptedInRequest: acceptedInRequest,
        eulaAlreadyAccepted: alreadyAcceptedCurrentVersion,
      },
    },
  });

  return { success: true };
}
