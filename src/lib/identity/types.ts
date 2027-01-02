/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Provider-neutral identity presented to ConferenceOS authorization code.
 *
 * Event membership deliberately does not live here: it is mutable,
 * event-scoped authorization data and remains resolved from the database by
 * `event-member.ts`. Keeping it out of the identity object avoids stale-token
 * access and prevents one event's membership from leaking into another.
 */
export type IdentityActor = {
  id: string;
  /** Verified primary email only; undefined when the primary is unverified. */
  email: string | undefined;
  /**
   * Normalize every provider-verified email by trimming, lowercasing, and deduplicating, including
   * the primary address. Exclude unverified addresses so linking uses only proven account ownership.
   */
  verifiedEmails: string[];
  firstName: string | null;
  lastName: string | null;
  imageUrl: string | null;
  /** Unknown values are preserved so the authorization matrix fails closed. */
  role: string;
};

/**
 * One atomic provider resolution. The subject and actor travel together so
 * authorization can bind them before reading roles or event identifiers.
 */
export type IdentityResolution =
  | { status: "ok"; subject: string; actor: IdentityActor | null }
  | { status: "unconfigured" }
  | { status: "unauthenticated" }
  | { status: "transient_error" };

/** A successful exact user-id lookup confirmed the account is absent.
 * All callers still fail closed unless they explicitly handle this case. */
export class IdentityAccountMissingError extends Error {
  constructor() {
    super("Verified account addresses unavailable");
    this.name = "IdentityAccountMissingError";
  }
}

/**
 * Server-side identity boundary. Authentication providers implement this;
 * product authorization code consumes it without importing provider SDKs.
 */
export interface IdentityProvider {
  readonly name: string;
  isConfigured(): boolean;
  resolveActor(): Promise<IdentityResolution>;
  /** Bypass request-memoized profile reads at sensitive post-lock write boundaries. */
  resolveFreshActor?(): Promise<IdentityResolution>;
  /** Authenticate the actual middleware request, outside the App Router headers context. */
  resolveRequestActor?(request: Request): Promise<IdentityResolution>;
  /**
   * Cheap subject lookup. `string` is a confirmed session, `null` is a
   * confirmed anonymous visitor. Must not convert an infrastructure or
   * programmer failure into `null` — throw (or let `resolveActor()`
   * return `transient_error`) so authorization gates can fail closed.
   */
  getSubject(): Promise<string | null>;
  getActor(): Promise<IdentityActor | null>;
  /**
   * Return accounts that verified this exact address, excluding unverified copies. Throw when the
   * provider cannot answer completely so callers fail closed.
   */
  findUserIdsWithVerifiedEmail(email: string): Promise<string[]>;
  /** Complete normalized verified mailbox set; absent capability must fail closed. */
  findVerifiedEmailsForUser?(userId: string): Promise<string[]>;
}
