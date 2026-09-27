/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
// Vendored verbatim from mrhinkle/allthingsai-org tools/content-sync/recordings.d.mts @ fb3a3f0.
// Keep in lockstep with that file; conference-os-specific code lives in ../index.ts.
export type YoutubeVideo = { youtubeId: string; title: string; published: string; publishedDay: string };
export type MeetupPastEvent = {
  id: string;
  title: string;
  dateTime: string;
  eventType: string;
  eventUrl: string;
  meetupUrl: string;
  recordedOn: string;
  description: string;
};
export type UnmatchedRecording = { youtubeId: string; reason: "no_match" | "no_summary" };
export type SyncedRecording = {
  youtubeId: string;
  title: string;
  format: "Lunch and learn" | "Workshop";
  recordedOn: string;
  durationMinutes: null;
  presenter: null;
  summary: string;
  meetupUrl: string;
  source: "sync";
};
export type RecordingsPayload = {
  _about: string;
  checkedAt: string;
  recordings: unknown[];
};

export const YOUTUBE_RSS_URL: string;
export const MEETUP_GQL_URL: string;
export const MEETUP_GROUP: string;
export const TIME_ZONE: string;
export const MATCH_WINDOW_DAYS: 45;
export const TITLE_OVERLAP_MIN: number;
export const MIN_SHARED_TOKENS: number;
export const SUMMARY_LIMIT: number;
export const MEETUP_PAGE_SIZE: number;
export const MEETUP_MAX_PAGES: number;
export const RECORDINGS_BUDGET_MS: number;

export function normalizeTitle(value: string): string;
export function titleTokens(value: string): string[];
export function titleOverlap(a: string, b: string): number;
export function sharedTokenCount(a: string, b: string): number;
export function displayTitle(meetupTitle: string): string;
export function recordingFormat(meetupTitle: string): "Lunch and learn" | "Workshop";
export function normalizeMeetupUrl(url: string): string | null;
export function stripMarkdown(text: string): string;
export function excerptSummary(description: string): string | null;
export function parseYoutubeRss(body: string): YoutubeVideo[];
export function fetchYoutubeRss(options?: { fetchImpl?: typeof fetch; url?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<string>;
export function fetchMeetupPastPage(options?: {
  fetchImpl?: typeof fetch;
  url?: string;
  cursor?: string | null;
  afterDateTime?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ nodes: MeetupPastEvent[]; hasNextPage: boolean; endCursor: string | null }>;
export function fetchMeetupPastEvents(options?: {
  fetchImpl?: typeof fetch;
  url?: string;
  afterDateTime?: string;
  signal?: AbortSignal;
  deadline?: number;
  budgetMs?: number;
}): Promise<MeetupPastEvent[]>;
export function matchCutoff(videos: readonly { publishedDay?: string }[]): string | null;
export function buildPayload(recordings: readonly unknown[], options?: { checkedAt?: string }): RecordingsPayload;
export function syncRecordings(options?: {
  previous?: unknown;
  syncedAt?: string;
  fetchImpl?: typeof fetch;
  budgetMs?: number;
}): Promise<{ payload: RecordingsPayload; added: number; unmatched: UnmatchedRecording[] }>;
