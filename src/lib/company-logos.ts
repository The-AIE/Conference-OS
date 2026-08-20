/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * company-logos: curated company-name -> domain map, originally wired up
 * to render real logos via Clearbit's public logo API
 * (logo.clearbit.com/{domain}) in the homepage CompanyMarquee.
 *
 * Verified in production (2026-07-17): Clearbit's free public Logo API
 * is dead — every logo.clearbit.com request in the marquee 404s/errors,
 * confirmed via a live browser check (58 of 64 marquee logo images
 * broken; only the 3 sponsor-provided Wikimedia-hosted logos load).
 * getCompanyLogoUrl() below is therefore disabled (always returns null)
 * so the marquee falls back to its plain-text treatment instead of
 * flashing broken image icons. The domain map is kept in case a
 * different logo provider (or self-hosted logo assets) replaces this —
 * see DOMAIN_BY_COMPANY for the companies we could confidently map.
 */

const DOMAIN_BY_COMPANY: Record<string, string> = {
  'OpenAI': 'openai.com',
  'Anthropic': 'anthropic.com',
  'Databricks': 'databricks.com',
  'Pinecone': 'pinecone.io',
  'McKinsey': 'mckinsey.com',
  'McKinsey Digital': 'mckinsey.com',
  'Scale AI': 'scale.com',
  'Weaviate': 'weaviate.io',
  'Microsoft': 'microsoft.com',
  'Zendesk': 'zendesk.com',
  'IBM': 'ibm.com',
  'IBM Research': 'ibm.com',
  'Stacklok': 'stacklok.com',
  'Tetrate': 'tetrate.io',
  'Dell Technologies': 'dell.com',
  'AWS': 'aws.amazon.com',
  'Amazon': 'amazon.com',
  'Intercom': 'intercom.com',
  'Vonage': 'vonage.com',
  'Meta': 'meta.com',
  'Intuit': 'intuit.com',
  'Duke University': 'duke.edu',
  'Auth0': 'auth0.com',
  'Netskope': 'netskope.com',
  'Orion Innovation': 'orioninc.com',
  'Netflix': 'netflix.com',
  'Red Hat': 'redhat.com',
  'Neo4j': 'neo4j.com',
  'PingCAP': 'pingcap.com',
  'Mistral AI': 'mistral.ai',
  'Fidelity Investments': 'fidelity.com',
  'GitHub': 'github.com',
  'GitLab': 'gitlab.com',
  'Ernst & Young': 'ey.com',
  'MapQuest': 'mapquest.com',
  'Google': 'google.com',
  'Google Cloud': 'google.com',
  'Docker': 'docker.com',
  'Apple': 'apple.com',
  'Block': 'block.xyz',
  'Visa': 'visa.com',
  'Walmart': 'walmart.com',
  'Twilio': 'twilio.com',
  'Elastic': 'elastic.co',
  'DigitalOcean': 'digitalocean.com',
  'Couchbase': 'couchbase.com',
  'Intel': 'intel.com',
  'Arm': 'arm.com',
  'Truist': 'truist.com',
  'U.S. Bank': 'usbank.com',
  'Stripe': 'stripe.com',
};

/**
 * Real company names known to this codebase (logo map keys).
 * Seed/fixture guards (#1425) reuse this list so invented speakers cannot
 * be attributed to real companies without inventing a parallel blocklist.
 */
export const REAL_COMPANY_NAMES: readonly string[] = Object.freeze(
  Object.keys(DOMAIN_BY_COMPANY)
);

/** Disabled — see file header. Always returns null so callers fall back
 * to plain text; kept as a function (not deleted) so re-enabling behind
 * a working logo provider is a one-line change. */
export function getCompanyLogoUrl(_companyName: string): string | null {
  void _companyName;
  void DOMAIN_BY_COMPANY;
  return null;
}
