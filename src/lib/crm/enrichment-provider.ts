/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Define provider-neutral enrichment with nullable fields for partial results. Network adapters are
 * not implemented here; the optional fixture is deterministic and performs no network requests.
 */

export type EnrichmentContactInput = {
  id: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  jobTitle?: string | null;
};

/**
 * Result of a provider lookup. All fields optional so a real provider can
 * return a partial fill; null means "unknown / not supplied".
 */
export type EnrichmentProviderResult = {
  companyName?: string | null;
  jobTitle?: string | null;
  linkedInUrl?: string | null;
  companySize?: string | null;
  industry?: string | null;
  provider?: string | null;
  confidence?: number | null;
  /** Provider-specific bag; stored as Json? on the enrichment row. */
  raw?: Record<string, unknown> | null;
};

export interface EnrichmentProvider {
  readonly name: string;
  enrich(contact: EnrichmentContactInput): Promise<EnrichmentProviderResult | null>;
}

/**
 * Fixture / no-op provider. Returns deterministic, clearly-marked fixture
 * values so the side-by-side UI and tests can exercise entered-vs-enriched
 * without a network dependency.
 *
 * `provider` is the string "fixture" so organizers can tell stub data from a
 * future real integration. Confidence is fixed at 0.5.
 */
export class FixtureEnrichmentProvider implements EnrichmentProvider {
  readonly name = "fixture";

  async enrich(
    contact: EnrichmentContactInput,
  ): Promise<EnrichmentProviderResult> {
    const localPart = contact.email.split("@")[0] || "unknown";
    const domain = contact.email.split("@")[1] || "example.com";
    const companyGuess =
      domain
        .split(".")[0]
        ?.replace(/[-_]/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase()) || "Unknown Co";

    return {
      // Prefer a distinct enriched company when entered already has one,
      // so the side-by-side UI can show a mismatch in demos/tests.
      companyName: contact.companyName
        ? `${contact.companyName} (enriched)`
        : `${companyGuess} Inc`,
      jobTitle: contact.jobTitle
        ? `${contact.jobTitle} (enriched)`
        : "Professional",
      linkedInUrl: `https://www.linkedin.com/in/${encodeURIComponent(localPart)}`,
      companySize: "51-200",
      industry: "Technology",
      provider: this.name,
      confidence: 0.5,
      raw: {
        fixture: true,
        sourceEmail: contact.email,
      },
    };
  }
}

/**
 * Disable enrichment by default and store no row when no real provider is configured.
 * Fixture-generated personal details must never appear to organizers as real provider data.
 */
export class NoopEnrichmentProvider implements EnrichmentProvider {
  readonly name = "none";

  async enrich(): Promise<EnrichmentProviderResult | null> {
    return null;
  }
}

/**
 * Fixture data is opt-in only: seeded demos and tests set it explicitly via
 * `setEnrichmentProvider`, or a non-production environment sets
 * `CRM_ENRICHMENT_FIXTURE=1`. It must never become the default by accident.
 */
function createDefaultEnrichmentProvider(): EnrichmentProvider {
  return process.env.CRM_ENRICHMENT_FIXTURE === "1"
    ? new FixtureEnrichmentProvider()
    : new NoopEnrichmentProvider();
}

let activeProvider: EnrichmentProvider = createDefaultEnrichmentProvider();

/** Resolve the active enrichment provider (disabled by default). */
export function getEnrichmentProvider(): EnrichmentProvider {
  return activeProvider;
}

/**
 * Test / seed / future-DI hook. Production uses the no-op provider until a
 * real provider is chosen and wired.
 */
export function setEnrichmentProvider(provider: EnrichmentProvider): void {
  activeProvider = provider;
}

export function resetEnrichmentProvider(): void {
  activeProvider = createDefaultEnrichmentProvider();
}
