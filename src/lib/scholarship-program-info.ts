/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from 'zod';
import { createLogger } from '@/lib/logger';

/**
 * Per-event scholarship program details shown in the public
 * /events/{slug}/scholarships page description: the program's rules and a
 * link to the organizer's own page about it. Events without an entry keep
 * the generic description in local/test runs; production requires complete copy.
 */
export interface ScholarshipProgramInfo {
  /** Program name used in the link text, e.g. "Ada Lovelace Scholarship". */
  name: string;
  /** The organizer's page describing the program. */
  url: string;
  /** Plain-text program rules shown in the page description. */
  terms: string;
  /**
   * When applicants hear back, as one plain-text sentence. Shown in the
   * page FAQ, on the confirmation page and in the confirmation email.
   * This is program copy on the event entry below, not page text.
   */
  decisionTiming: string;
  /** Optional event-specific session and workshop access description. */
  workshopAccess?: string;
}

const programSchema = z.record(z.string(), z.object({
  name: z.string().min(1),
  url: z.string().url().refine((url) => /^https?:\/\//.test(url)),
  terms: z.string().min(1),
  decisionTiming: z.string().min(1),
  workshopAccess: z.string().min(1).optional(),
}));
const log = createLogger('scholarship-program-info');

/** Cache validation, including failures, until the operator changes the raw configuration. */
let cachedRaw: string | undefined;
let cachedPrograms: Readonly<Record<string, ScholarshipProgramInfo>> = {};
let initialized = false;
function configuredPrograms(): Readonly<Record<string, ScholarshipProgramInfo>> {
  const raw = process.env.SCHOLARSHIP_PROGRAMS_JSON;
  if (initialized && raw === cachedRaw) return cachedPrograms;
  initialized = true; cachedRaw = raw; cachedPrograms = {};
  if (!raw?.trim()) return cachedPrograms;
  try {
    return cachedPrograms = programSchema.parse(JSON.parse(raw));
  } catch {
    log.error('SCHOLARSHIP_PROGRAMS_JSON is invalid; production scholarship information is unavailable');
    return cachedPrograms;
  }
}

/**
 * Events without a program entry make no promise about response time:
 * organizers often award seats in one batch closer to the event.
 */
export const DEFAULT_SCHOLARSHIP_DECISION_TIMING =
  "We'll email you when we've made a decision.";

export function scholarshipProgramInfo(
  eventSlug: string,
): ScholarshipProgramInfo | null {
  const programs = configuredPrograms();
  if ((!Object.hasOwn(programs, eventSlug) || !programs[eventSlug]?.workshopAccess) && (process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_APP_ENV === "production")) {
    throw new Error("Scholarship program information is unavailable.");
  }
  return Object.hasOwn(programs, eventSlug)
    ? programs[eventSlug]
    : null;
}

/** The decision-timing sentence for an event, with the neutral default. */
export function scholarshipDecisionTiming(eventSlug: string): string {
  return (
    scholarshipProgramInfo(eventSlug)?.decisionTiming ??
    DEFAULT_SCHOLARSHIP_DECISION_TIMING
  );
}
