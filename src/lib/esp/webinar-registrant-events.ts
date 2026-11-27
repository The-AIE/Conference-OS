/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Inngest event names + payloads for VirtualRegistration ↔ Beehiiv webinar
 * registrant sync (#469).
 */

export const WEBINAR_REGISTRANT_PUSH_REQUESTED =
  "virtual-registration/beehiiv.push" as const;

export const WEBINAR_REGISTRANT_RECONCILE_REQUESTED =
  "virtual-registration/beehiiv.reconcile" as const;

export type WebinarRegistrantPushData = {
  /** ConferenceOS VirtualRegistration.id */
  virtualRegistrationId: string;
};

export type WebinarRegistrantReconcileData = {
  /**
   * When set, reconcile only this VirtualSession.
   * When omitted, the job walks all BEEHIIV-linked sessions with an externalId.
   */
  virtualSessionId?: string;
};
