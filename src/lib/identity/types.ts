/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
   * Every email the provider marks verified (primary included), trimmed,
   * lowercased, and de-duplicated (#2001). Unverified addresses never appear.
   * Used to link records a person created under any of their own addresses.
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

/**
 * Server-side identity boundary. Authentication providers implement this;
 * product authorization code consumes it without importing provider SDKs.
 */
export interface IdentityProvider {
  readonly name: string;
  isConfigured(): boolean;
  resolveActor(): Promise<IdentityResolution>;
  /**
   * Cheap subject lookup. `string` is a confirmed session, `null` is a
   * confirmed anonymous visitor. Must not convert an infrastructure or
   * programmer failure into `null` — throw (or let `resolveActor()`
   * return `transient_error`) so authorization gates can fail closed.
   */
  getSubject(): Promise<string | null>;
  getActor(): Promise<IdentityActor | null>;
  /**
   * Ids of the accounts on which this exact address is verified (#2001 PR 2).
   * Unverified copies never count. Throws when the provider can't answer
   * completely, so callers fail closed.
   */
  findUserIdsWithVerifiedEmail(email: string): Promise<string[]>;
}
