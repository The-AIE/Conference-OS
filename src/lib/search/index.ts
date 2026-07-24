/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export {
  bestFieldRank,
  DEFAULT_SEARCH_LIMIT,
  MATCH_RANK,
  MIN_SEARCH_QUERY_LENGTH,
  normalizeSearchQuery,
  rankAndLimit,
  rankMatch,
  type MatchRank,
  type RankableItem,
} from "./ranking";

export {
  isEventScoped,
  isPrivateEventVisibility,
  isPublicEventScoped,
  isPublicEventStatus,
  isPubliclyListedEvent,
  isPublicPage,
  isPublicScheduleStatus,
  isPublicSession,
  PUBLIC_EVENT_STATUSES,
} from "./scope";

export {
  searchPublicContent,
  type PublicSearchDb,
} from "./public-search";

export {
  searchOrganizerContent,
  type OrganizerSearchDb,
} from "./organizer-search";

export {
  ORGANIZER_GROUP_LABELS,
  PUBLIC_GROUP_LABELS,
  type OrganizerSearchResultType,
  type PublicSearchResultType,
  type SearchResponse,
  type SearchResultGroup,
  type SearchResultItem,
} from "./types";
