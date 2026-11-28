/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Return null for incomplete structured data rather than placeholders, requiring event name,
 * startDate, and location together. Escape less-than signs in serialized JSON because organizer
 * text containing a closing script tag must not terminate the JSON-LD element.
 */

const SCHEMA_ORG = "https://schema.org";

const EVENT_STATUS_IRI: Record<string, string> = {
  PUBLISHED: `${SCHEMA_ORG}/EventScheduled`,
  COMPLETED: `${SCHEMA_ORG}/EventScheduled`,
  CANCELLED: `${SCHEMA_ORG}/EventCancelled`,
};

export type JsonLdObject = Record<string, unknown>;

export type EventJsonLdVenue = {
  name?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
};

export type EventJsonLdInput = {
  name: string;
  startDate: Date | string;
  endDate?: Date | string | null;
  status?: string | null;
  venue?: EventJsonLdVenue | null;
  organizer?: { name: string; url: string } | null;
};

export type OrganizationJsonLdInput = {
  name: string;
  logoUrl?: string | null;
  blurb?: string | null;
};

function nonEmpty(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Emit full ISO instants for event dates because no stored flag distinguishes a bare date from a
 * real time at UTC midnight. Dropping the time could move an evening event to the wrong calendar
 * day.
 */
function asIsoInstant(
  value: Date | string | null | undefined
): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

function absoluteUrl(
  raw: string | null | undefined,
  origin: string
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  if (trimmed.startsWith("/")) return `${origin}${trimmed}`;
  return `${origin}/${trimmed}`;
}

function buildPostalAddress(
  venue: EventJsonLdVenue
): JsonLdObject | undefined {
  const address: JsonLdObject = { "@type": "PostalAddress" };
  const streetAddress = nonEmpty(venue.address);
  const addressLocality = nonEmpty(venue.city);
  const addressRegion = nonEmpty(venue.state);
  const postalCode = nonEmpty(venue.zip);
  const addressCountry = nonEmpty(venue.country);
  if (streetAddress) address.streetAddress = streetAddress;
  if (addressLocality) address.addressLocality = addressLocality;
  if (addressRegion) address.addressRegion = addressRegion;
  if (postalCode) address.postalCode = postalCode;
  if (addressCountry) address.addressCountry = addressCountry;
  return Object.keys(address).length > 1 ? address : undefined;
}

function buildPlace(venue: EventJsonLdVenue | null | undefined): JsonLdObject | null {
  if (!venue) return null;
  const name = nonEmpty(venue.name);
  const address = buildPostalAddress(venue);
  // Google Event rich results require location.address, not just a name.
  if (!address) return null;
  return {
    "@type": "Place",
    ...(name ? { name } : {}),
    address,
  };
}

/**
 * schema.org `Event`. Returns null when name, startDate, or location is
 * missing — Google's Event rich result requires all three.
 */
export function buildEventJsonLd(
  event: EventJsonLdInput,
  canonicalUrl: string
): JsonLdObject | null {
  const name = nonEmpty(event.name);
  const startDate = asIsoInstant(event.startDate);
  const location = buildPlace(event.venue);
  const url = nonEmpty(canonicalUrl);
  if (!name || !startDate || !location) return null;

  const jsonLd: JsonLdObject = {
    "@context": SCHEMA_ORG,
    "@type": "Event",
    name,
    startDate,
    location,
  };

  if (url) jsonLd.url = url;

  const endDate = asIsoInstant(event.endDate);
  if (endDate) jsonLd.endDate = endDate;

  const eventStatus = event.status
    ? EVENT_STATUS_IRI[event.status]
    : undefined;
  if (eventStatus) jsonLd.eventStatus = eventStatus;

  const organizerName = nonEmpty(event.organizer?.name);
  const organizerUrl = nonEmpty(event.organizer?.url);
  if (organizerName && organizerUrl) {
    jsonLd.organizer = {
      "@type": "Organization",
      name: organizerName,
      url: organizerUrl,
    };
  }

  return jsonLd;
}

/**
 * schema.org `Organization` for the install singleton. Returns null when
 * there is no row (or no name) so the caller can skip the tag.
 */
export function buildOrganizationJsonLd(
  organization: OrganizationJsonLdInput | null | undefined,
  origin: string
): JsonLdObject | null {
  const name = nonEmpty(organization?.name);
  const url = nonEmpty(origin);
  if (!name || !url) return null;

  const jsonLd: JsonLdObject = {
    "@context": SCHEMA_ORG,
    "@type": "Organization",
    name,
    url,
  };

  const logo = organization ? absoluteUrl(organization.logoUrl, origin) : undefined;
  if (logo) jsonLd.logo = logo;

  const description = nonEmpty(organization?.blurb);
  if (description) jsonLd.description = description;

  return jsonLd;
}

/**
 * schema.org `WebSite` for the org homepage. Same absence rule as
 * Organization: no row / no name → null.
 */
export function buildWebSiteJsonLd(
  organization: { name: string } | null | undefined,
  origin: string
): JsonLdObject | null {
  const name = nonEmpty(organization?.name);
  const url = nonEmpty(origin);
  if (!name || !url) return null;

  return {
    "@context": SCHEMA_ORG,
    "@type": "WebSite",
    name,
    url,
  };
}

/** Serialize JSON-LD and escape `<` so `</script>` cannot break out of the tag. */
export function stringifyJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}
