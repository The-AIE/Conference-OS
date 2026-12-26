/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Make partner-onboarding decisions without Prisma or Clerk I/O. Clerk owns credentials; this
 * module enforces partner binding, expiry, replay prevention, issuance throttling, least-privilege
 * routes, and token redaction.
 */

import { normalizeContactEmail } from "@/lib/org-partner-contacts-core";

/** M2 — tokens expire in 24 hours. Owner may tighten; never lengthen. */
export const PARTNER_ONBOARDING_TTL_MS = 24 * 60 * 60 * 1000;

/** M6 — at most three issuances per email in any 24h window. */
export const PARTNER_ONBOARDING_MAX_ISSUES_PER_EMAIL_24H = 3;

/** M6 — minimum gap between issuances to the same email. */
export const PARTNER_ONBOARDING_MIN_INTERVAL_MS = 15 * 60 * 1000;

export const PARTNER_ONBOARDING_WIZARD_FLAG = "PARTNER_ONBOARDING_WIZARD_ENABLED";

export const PARTNER_ONBOARDING_STEPS = [
  "profile",
  "contacts",
  "logo",
  "review",
] as const;

export type PartnerOnboardingStep = (typeof PARTNER_ONBOARDING_STEPS)[number];

export const PARTNER_ONBOARDING_REDEEM_PATH = "/partner-onboarding/redeem";
export const PARTNER_ONBOARDING_WIZARD_BASE = "/sponsor/onboarding";

export type PartnerOnboardingInviteStatus =
  | "PENDING"
  | "REDEEMED"
  | "EXPIRED"
  | "REVOKED";

export type PartnerOnboardingClerkKind = "INVITATION" | "SIGN_IN_TOKEN";

export type PartnerOnboardingErrorCode =
  | "flag_disabled"
  | "sponsor_not_found"
  | "event_sponsor_mismatch"
  | "email_invalid"
  | "email_not_on_record"
  | "self_registration_blocked"
  | "throttled"
  | "invite_not_found"
  | "invite_replayed"
  | "invite_expired"
  | "invite_revoked"
  | "email_mismatch"
  | "session_missing"
  | "least_privilege"
  | "token_leak"
  | "clerk_unavailable";

export type PartnerOnboardingDecision =
  | { ok: true }
  | { ok: false; code: PartnerOnboardingErrorCode; message: string };

const MESSAGES: Record<PartnerOnboardingErrorCode, string> = {
  flag_disabled: "Partner onboarding is turned off.",
  sponsor_not_found:
    "Invite a contact on an existing sponsor or partner record. This link cannot create one.",
  event_sponsor_mismatch:
    "That sponsorship is not attached to the selected partner record.",
  email_invalid: "Enter a valid email address.",
  email_not_on_record:
    "That email is not on file for this partner. Add them as a contact first.",
  self_registration_blocked:
    "Partners cannot self-register. An organizer must invite an existing record.",
  throttled:
    "An invitation was recently sent to this address. Wait before requesting another.",
  invite_not_found: "This invitation link is not valid.",
  invite_replayed:
    "This invitation link has already been used. Ask the organizer for a new invite if you still need access.",
  invite_expired:
    "This invitation link has expired. Ask the organizer to send a new one.",
  invite_revoked:
    "This invitation was revoked. Ask the organizer for a new invite.",
  email_mismatch:
    "This invitation is bound to a different email address and cannot sign you in.",
  session_missing: "Sign-in did not complete. Request a new invitation.",
  least_privilege:
    "This session can only open this partner's onboarding surface.",
  token_leak: "Invitation tickets must not appear after redemption.",
  clerk_unavailable:
    "The invitation service is temporarily unavailable. Try again in a few minutes.",
};

export function partnerOnboardingMessage(
  code: PartnerOnboardingErrorCode
): string {
  return MESSAGES[code];
}

export function fail(
  code: PartnerOnboardingErrorCode
): { ok: false; code: PartnerOnboardingErrorCode; message: string } {
  return { ok: false, code, message: MESSAGES[code] };
}

const OK: PartnerOnboardingDecision = { ok: true };

export function isPartnerOnboardingWizardEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  const raw = env[PARTNER_ONBOARDING_WIZARD_FLAG];
  if (raw == null || raw === "") return true;
  const normalized = raw.trim().toLowerCase();
  return normalized !== "0" && normalized !== "false" && normalized !== "off";
}

export function expiresAtFrom(
  issuedAt: Date,
  ttlMs: number = PARTNER_ONBOARDING_TTL_MS
): Date {
  return new Date(issuedAt.getTime() + ttlMs);
}

export function isExpiredAt(
  expiresAt: Date | string,
  now: Date
): boolean {
  return new Date(expiresAt).getTime() <= now.getTime();
}

export type KnownContact = {
  email: string | null | undefined;
};

/**
 * Require the invitee email to exist on the sponsor or an OrgPartnerContact. Onboarding must never
 * create a partner record or authenticate an unbound address.
 */
export function emailIsOnSponsorRecord(
  email: string,
  sponsor: { contactEmail?: string | null },
  contacts: readonly KnownContact[]
): boolean {
  const want = normalizeContactEmail(email);
  if (!want) return false;
  const embedded = normalizeContactEmail(sponsor.contactEmail);
  if (contacts.length === 0 && embedded && embedded === want) return true;
  return contacts.some((c) => normalizeContactEmail(c.email) === want);
}

export type IssueThrottleInput = {
  recentIssueCount24h: number;
  lastIssuedAt: Date | string | null;
  now: Date;
};

/** M6 — fail closed when the email has been issued too recently. */
export function decideIssueThrottle(
  input: IssueThrottleInput
): PartnerOnboardingDecision {
  if (input.recentIssueCount24h >= PARTNER_ONBOARDING_MAX_ISSUES_PER_EMAIL_24H) {
    return fail("throttled");
  }
  if (input.lastIssuedAt) {
    const last = new Date(input.lastIssuedAt).getTime();
    if (input.now.getTime() - last < PARTNER_ONBOARDING_MIN_INTERVAL_MS) {
      return fail("throttled");
    }
  }
  return OK;
}

export type DecideIssueInput = {
  enabled: boolean;
  sponsorExists: boolean;
  eventSponsorBelongsToSponsor: boolean;
  email: string;
  emailOnRecord: boolean;
  recentIssueCount24h: number;
  lastIssuedAt: Date | string | null;
  now: Date;
};

/** Organizer issuance gate — M3 + M6 + flag. Never creates a partner. */
export function decideIssue(input: DecideIssueInput): PartnerOnboardingDecision {
  if (!input.enabled) return fail("flag_disabled");
  if (!input.sponsorExists) return fail("sponsor_not_found");
  if (!input.eventSponsorBelongsToSponsor) {
    return fail("event_sponsor_mismatch");
  }
  if (!normalizeContactEmail(input.email)) return fail("email_invalid");
  if (!input.emailOnRecord) return fail("email_not_on_record");
  return decideIssueThrottle({
    recentIssueCount24h: input.recentIssueCount24h,
    lastIssuedAt: input.lastIssuedAt,
    now: input.now,
  });
}

export type DecideRedeemInput = {
  invite: {
    status: PartnerOnboardingInviteStatus;
    email: string;
    sponsorId: string;
    expiresAt: Date | string;
  } | null;
  sessionEmail: string | null | undefined;
  sessionPresent: boolean;
  now: Date;
  /** True when the caller still presented `__clerk_ticket` after a prior redeem. */
  ticketPresented: boolean;
};

/**
 * Token consumption gate.
 *
 * M1 — a redeemed invite cannot authenticate again via the ticket.
 * M2 — expired PENDING invites fail closed.
 * M3 — session email must match the bound invite email.
 *
 * Resume without a ticket after a successful redeem is allowed (wizard
 * interruption). That is not a token replay.
 */
export function decideRedeem(input: DecideRedeemInput): PartnerOnboardingDecision {
  const invite = input.invite;
  if (!invite) return fail("invite_not_found");

  if (invite.status === "REVOKED") return fail("invite_revoked");

  if (invite.status === "REDEEMED") {
    if (input.ticketPresented) return fail("invite_replayed");
    if (!input.sessionPresent) return fail("invite_replayed");
    const bound = normalizeContactEmail(invite.email);
    const got = normalizeContactEmail(input.sessionEmail);
    if (!bound || !got || bound !== got) return fail("email_mismatch");
    return OK;
  }

  if (invite.status === "EXPIRED" || isExpiredAt(invite.expiresAt, input.now)) {
    return fail("invite_expired");
  }

  if (invite.status !== "PENDING") return fail("invite_not_found");

  if (!input.sessionPresent) return fail("session_missing");
  const bound = normalizeContactEmail(invite.email);
  const got = normalizeContactEmail(input.sessionEmail);
  if (!bound || !got || bound !== got) return fail("email_mismatch");
  return OK;
}

export function wizardPathForInvite(inviteId: string): string {
  return `${PARTNER_ONBOARDING_WIZARD_BASE}/${inviteId}`;
}

export function redeemPathForInvite(
  inviteId: string,
  kind: PartnerOnboardingClerkKind
): string {
  const params = new URLSearchParams({
    invite: inviteId,
    kind: kind === "SIGN_IN_TOKEN" ? "sign_in" : "invitation",
  });
  return `${PARTNER_ONBOARDING_REDEEM_PATH}?${params.toString()}`;
}

/** M5 — post-redemption location must be the session-scoped wizard, no ticket. */
export function postRedeemRedirectPath(inviteId: string): string {
  return wizardPathForInvite(inviteId);
}

const TICKET_QUERY_KEYS = new Set([
  "__clerk_ticket",
  "clerk_ticket",
  "ticket",
  "token",
  "sign_in_token",
]);

function parseMaybeUrl(raw: string): URL | null {
  try {
    if (/^https?:\/\//i.test(raw)) return new URL(raw);
    if (raw.startsWith("/")) return new URL(raw, "https://conference-os.invalid");
    return null;
  } catch {
    return null;
  }
}

/** Drop Clerk ticket/token query keys. Used after session establishment. */
export function stripClerkTicketFromUrl(raw: string): string {
  const url = parseMaybeUrl(raw);
  if (!url) return raw;
  let removed = false;
  for (const key of [...url.searchParams.keys()]) {
    if (TICKET_QUERY_KEYS.has(key.toLowerCase())) {
      url.searchParams.delete(key);
      removed = true;
    }
  }
  if (!removed) return raw;
  const search = url.searchParams.toString();
  const path = `${url.pathname}${search ? `?${search}` : ""}${url.hash}`;
  return /^https?:\/\//i.test(raw) ? `${url.origin}${path}` : path;
}

export function urlContainsClerkTicket(raw: string): boolean {
  const url = parseMaybeUrl(raw);
  if (!url) return false;
  return [...url.searchParams.keys()].some((key) =>
    TICKET_QUERY_KEYS.has(key.toLowerCase())
  );
}

const SECRET_FIELD_KEYS = new Set([
  "token",
  "ticket",
  "__clerk_ticket",
  "clerk_ticket",
  "signInToken",
  "sign_in_token",
  "invitationUrl",
  "url",
]);

/**
 * M5 — never log the Clerk ticket, sign-in token, or invitation URL.
 * Replaces matching keys with "[redacted]".
 */
export function redactOnboardingSecrets(
  fields: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!fields) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SECRET_FIELD_KEYS.has(key) || TICKET_QUERY_KEYS.has(key.toLowerCase())) {
      out[key] = "[redacted]";
      continue;
    }
    if (typeof value === "string" && urlContainsClerkTicket(value)) {
      out[key] = stripClerkTicketFromUrl(value);
      continue;
    }
    out[key] = value;
  }
  return out;
}

export function isPartnerOnboardingWizardPath(pathname: string): boolean {
  return (
    pathname === PARTNER_ONBOARDING_WIZARD_BASE ||
    pathname.startsWith(`${PARTNER_ONBOARDING_WIZARD_BASE}/`)
  );
}

export function isPartnerOnboardingRedeemPath(pathname: string): boolean {
  return (
    pathname === PARTNER_ONBOARDING_REDEEM_PATH ||
    pathname.startsWith(`${PARTNER_ONBOARDING_REDEEM_PATH}/`)
  );
}

/**
 * #860 — site roles a redemption keeps. Each carries its own responsibilities (or is already
 * sponsor/admin), so the onboarding grant must not overwrite it. Kept as a local list so this
 * module stays importable from client components (must not pull `@/lib/authz` → Clerk/DB).
 */
export const PARTNER_ONBOARDING_PRESERVED_ROLES = [
  "admin",
  "sponsor",
  "speaker",
  "reviewer",
  "promoter",
  "checkin",
] as const;

/**
 * #860 — the role stored after redemption. A preserved role is kept as-is; attendees, new accounts
 * and anything unrecognised become `sponsor`. Never produces `admin` unless the account already
 * held it, so redeeming cannot elevate anyone.
 */
export function onboardingRoleAfterRedeem(existing: unknown): string {
  return typeof existing === "string" &&
    (PARTNER_ONBOARDING_PRESERVED_ROLES as readonly string[]).includes(existing)
    ? existing
    : "sponsor";
}

/**
 * M4 — the onboarding grant is the persisted, bound invite, not the site role. Any signed-in role
 * may open the wizard for an invite bound to it (#860); organizer/admin actions stay denied unless
 * the account is already a site admin.
 */
export function canSponsorRoleOpenOnboarding(role: string | null | undefined): boolean {
  return typeof role === "string" && role.length > 0;
}

export function canSponsorRoleOpenOrganizer(role: string | null | undefined): boolean {
  return role === "admin";
}

export function isWizardStep(value: string | null | undefined): value is PartnerOnboardingStep {
  return (
    typeof value === "string" &&
    (PARTNER_ONBOARDING_STEPS as readonly string[]).includes(value)
  );
}

export function nextWizardStep(
  current: PartnerOnboardingStep
): PartnerOnboardingStep | "complete" {
  const idx = PARTNER_ONBOARDING_STEPS.indexOf(current);
  if (idx < 0 || idx >= PARTNER_ONBOARDING_STEPS.length - 1) return "complete";
  return PARTNER_ONBOARDING_STEPS[idx + 1]!;
}

/** Clerk publicMetadata copied onto the user when the invitation is accepted. */
export function invitationPublicMetadata(input: {
  inviteId: string;
  sponsorId: string;
}): Record<string, string> {
  return {
    role: "sponsor",
    partnerOnboardingInviteId: input.inviteId,
    partnerOnboardingSponsorId: input.sponsorId,
  };
}

export function clerkKindFromQuery(
  raw: string | null | undefined
): PartnerOnboardingClerkKind {
  return raw === "sign_in" ? "SIGN_IN_TOKEN" : "INVITATION";
}
