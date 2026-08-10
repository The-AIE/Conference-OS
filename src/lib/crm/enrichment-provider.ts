/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Provider-agnostic CRM contact enrichment interface (#1250).
 *
 * A real Clearbit/Apollo/PDL adapter is explicit follow-up scope. Until then
 * the only implementation is a deterministic fixture that never makes a
 * network call and never invents a third-party field shape beyond the
 * generously-nullable columns on CrmContactEnrichment.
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
 * Default provider: enrichment disabled. Returns null so `enrichCrmContact`
 * writes no row at all.
 *
 * This is deliberately the default rather than the fixture. The fixture
 * fabricates per-person values — a company, a job title, an industry, and a
 * guessed LinkedIn profile URL — and persisting those for a real human would
 * put invented personal data in front of organizers as though a provider had
 * returned it. Until a real provider is chosen (#1250 follow-up), the honest
 * behaviour is to store nothing.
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
export function createDefaultEnrichmentProvider(): EnrichmentProvider {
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
