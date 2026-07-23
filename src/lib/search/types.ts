/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { MatchRank } from "./ranking";

/** Public result types shown on /search. */
export type PublicSearchResultType =
  | "event"
  | "session"
  | "speaker"
  | "sponsor"
  | "track"
  | "page";

/** Organizer result types (event-scoped console search). */
export type OrganizerSearchResultType =
  | "session"
  | "registration"
  | "sponsor"
  | "cfp"
  | "expense"
  | "vendor";

export interface SearchResultItem {
  id: string;
  type: string;
  title: string;
  subtitle?: string | null;
  href: string;
  rank: MatchRank;
  /** Used by rankAndLimit secondary sort. */
  label?: string;
  eventSlug?: string;
  eventName?: string;
}

export interface SearchResultGroup {
  type: string;
  label: string;
  items: SearchResultItem[];
}

export interface SearchResponse {
  query: string;
  total: number;
  groups: SearchResultGroup[];
}

export const PUBLIC_GROUP_LABELS: Record<PublicSearchResultType, string> = {
  event: "Events",
  session: "Sessions",
  speaker: "Speakers",
  sponsor: "Sponsors",
  track: "Tracks",
  page: "Pages",
};

export const ORGANIZER_GROUP_LABELS: Record<OrganizerSearchResultType, string> =
  {
    session: "Sessions",
    registration: "Registrations",
    sponsor: "Sponsors",
    cfp: "CFP submissions",
    expense: "Expenses",
    vendor: "Vendors",
  };
