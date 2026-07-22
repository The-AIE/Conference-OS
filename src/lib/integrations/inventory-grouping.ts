/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for the organizer Integrations inventory: filter, sort by
 * F-18 display priority, and group by INTEGRATION_CATEGORIES.
 * Client-safe (no env evaluation, no server-only imports).
 */

import {
  INTEGRATION_CATEGORIES,
  INTEGRATION_DISPLAY_PRIORITY,
  type IntegrationCardDto,
  type IntegrationCategory,
} from "./catalog-shared";

export type IntegrationCategoryFilter = "all" | IntegrationCategory;

export interface IntegrationSection {
  category: IntegrationCategory;
  entries: IntegrationCardDto[];
}

/**
 * Lower INTEGRATION_DISPLAY_PRIORITY rank sorts first (Beehiiv → Monday →
 * Mailchimp → Kit). Unknown ids fall after known priorities, then by name.
 */
export function sortIntegrationsByDisplayPriority(
  a: IntegrationCardDto,
  b: IntegrationCardDto,
): number {
  const aRank = INTEGRATION_DISPLAY_PRIORITY[a.id] ?? 1000;
  const bRank = INTEGRATION_DISPLAY_PRIORITY[b.id] ?? 1000;
  if (aRank !== bRank) return aRank - bRank;
  return a.name.localeCompare(b.name);
}

/** Case-insensitive match against name, description, category, status, env. */
export function matchesIntegrationQuery(
  integration: IntegrationCardDto,
  query: string,
): boolean {
  if (!query) return true;
  const haystack = [
    integration.name,
    integration.description,
    integration.category,
    integration.statusLabel,
    ...integration.requiredEnv,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

/**
 * Narrow inventory by category tab and/or free-text query, then sort by
 * display priority within the filtered set.
 */
export function filterIntegrations(
  integrations: readonly IntegrationCardDto[],
  options: {
    categoryFilter?: IntegrationCategoryFilter;
    query?: string;
  } = {},
): IntegrationCardDto[] {
  const categoryFilter = options.categoryFilter ?? "all";
  const normalizedQuery = (options.query ?? "").trim().toLowerCase();

  return integrations
    .filter((integration) => {
      if (
        categoryFilter !== "all" &&
        integration.category !== categoryFilter
      ) {
        return false;
      }
      return matchesIntegrationQuery(integration, normalizedQuery);
    })
    .slice()
    .sort(sortIntegrationsByDisplayPriority);
}

/**
 * Group cards into sections in INTEGRATION_CATEGORIES order. Empty categories
 * are omitted. Entries within each section are display-priority sorted.
 */
export function groupIntegrationsByCategory(
  integrations: readonly IntegrationCardDto[],
): IntegrationSection[] {
  return INTEGRATION_CATEGORIES.map((category) => {
    const entries = integrations
      .filter((integration) => integration.category === category)
      .slice()
      .sort(sortIntegrationsByDisplayPriority);
    return { category, entries };
  }).filter((section) => section.entries.length > 0);
}

/**
 * Filter then group — the single entry point used by the inventory UI.
 */
export function buildIntegrationSections(
  integrations: readonly IntegrationCardDto[],
  options: {
    categoryFilter?: IntegrationCategoryFilter;
    query?: string;
  } = {},
): IntegrationSection[] {
  return groupIntegrationsByCategory(filterIntegrations(integrations, options));
}
