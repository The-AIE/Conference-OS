/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  buildEventJsonLd,
  buildOrganizationJsonLd,
  buildWebSiteJsonLd,
  stringifyJsonLd,
} from "@/lib/json-ld";

const VENUE = {
  name: "Durham Convention Center",
  address: "301 W Morgan St",
  city: "Durham",
  state: "NC",
  zip: "27701",
  country: "US",
};

const EVENT = {
  name: "Helios Summit 2027",
  startDate: new Date("2027-05-01T12:00:00.000Z"),
  endDate: new Date("2027-05-02T20:00:00.000Z"),
  status: "PUBLISHED",
  venue: VENUE,
  organizer: {
    name: "Helios Collective",
    url: "https://app.example.com",
  },
};

const CANONICAL = "https://app.example.com/events/helios-2027";

describe("buildEventJsonLd", () => {
  it("emits Event schema with required Rich Results fields from the live record", () => {
    expect(buildEventJsonLd(EVENT, CANONICAL)).toEqual({
      "@context": "https://schema.org",
      "@type": "Event",
      name: "Helios Summit 2027",
      startDate: "2027-05-01T12:00:00.000Z",
      endDate: "2027-05-02T20:00:00.000Z",
      eventStatus: "https://schema.org/EventScheduled",
      url: CANONICAL,
      location: {
        "@type": "Place",
        name: "Durham Convention Center",
        address: {
          "@type": "PostalAddress",
          streetAddress: "301 W Morgan St",
          addressLocality: "Durham",
          addressRegion: "NC",
          postalCode: "27701",
          addressCountry: "US",
        },
      },
      organizer: {
        "@type": "Organization",
        name: "Helios Collective",
        url: "https://app.example.com",
      },
    });
  });

  it("maps CANCELLED to EventCancelled and COMPLETED to EventScheduled", () => {
    expect(
      buildEventJsonLd({ ...EVENT, status: "CANCELLED" }, CANONICAL)?.eventStatus
    ).toBe("https://schema.org/EventCancelled");
    expect(
      buildEventJsonLd({ ...EVENT, status: "COMPLETED" }, CANONICAL)?.eventStatus
    ).toBe("https://schema.org/EventScheduled");
  });

  it("omits eventStatus for DRAFT/COMING_SOON rather than guessing", () => {
    expect(
      buildEventJsonLd({ ...EVENT, status: "DRAFT" }, CANONICAL)
    ).not.toHaveProperty("eventStatus");
    expect(
      buildEventJsonLd({ ...EVENT, status: "COMING_SOON" }, CANONICAL)
    ).not.toHaveProperty("eventStatus");
  });

  it("omits empty address fields and organizer when they are absent", () => {
    const jsonLd = buildEventJsonLd(
      {
        ...EVENT,
        organizer: null,
        venue: {
          name: "The Lawn",
          address: "  ",
          city: "Durham",
          state: null,
          zip: null,
          country: "",
        },
      },
      CANONICAL
    );
    expect(jsonLd).not.toHaveProperty("organizer");
    expect(jsonLd?.location).toEqual({
      "@type": "Place",
      name: "The Lawn",
      address: {
        "@type": "PostalAddress",
        addressLocality: "Durham",
      },
    });
  });

  it("returns null when name, startDate, or location is missing", () => {
    expect(
      buildEventJsonLd({ ...EVENT, name: "  " }, CANONICAL)
    ).toBeNull();
    expect(
      buildEventJsonLd({ ...EVENT, startDate: "not-a-date" }, CANONICAL)
    ).toBeNull();
    expect(
      buildEventJsonLd({ ...EVENT, venue: null }, CANONICAL)
    ).toBeNull();
    expect(
      buildEventJsonLd(
        { ...EVENT, venue: { name: "", address: "", city: "", state: "" } },
        CANONICAL
      )
    ).toBeNull();
  });

  it("returns null when the venue has a name but no usable address", () => {
    expect(
      buildEventJsonLd(
        {
          ...EVENT,
          venue: { name: "The Lawn", address: "", city: "", state: "" },
        },
        CANONICAL
      )
    ).toBeNull();
    expect(
      buildEventJsonLd(
        {
          ...EVENT,
          venue: { name: "The Lawn", address: "  ", city: " ", state: "\t" },
        },
        CANONICAL
      )
    ).toBeNull();
  });

  it("emits the stored ISO instant for startDate/endDate, including a non-midnight time", () => {
    const midnight = buildEventJsonLd(
      {
        ...EVENT,
        startDate: new Date("2027-05-01T00:00:00.000Z"),
        endDate: new Date("2027-05-02T00:00:00.000Z"),
      },
      CANONICAL
    );
    expect(midnight?.startDate).toBe("2027-05-01T00:00:00.000Z");
    expect(midnight?.endDate).toBe("2027-05-02T00:00:00.000Z");

    // A NY evening (May 1 9pm) stores as the next UTC calendar day. Date-only
    // YYYY-MM-DD would emit May 2 and drop the organizer-specified time.
    const timed = buildEventJsonLd(
      {
        ...EVENT,
        startDate: new Date("2027-05-02T01:00:00.000Z"),
        endDate: new Date("2027-05-02T20:00:00.000Z"),
      },
      CANONICAL
    );
    expect(timed?.startDate).toBe("2027-05-02T01:00:00.000Z");
    expect(timed?.endDate).toBe("2027-05-02T20:00:00.000Z");
  });
});

describe("buildOrganizationJsonLd / buildWebSiteJsonLd", () => {
  it("emits Organization and WebSite from the singleton row", () => {
    const org = {
      name: "Helios Collective",
      logoUrl: "https://cdn.example.com/logo.png",
      blurb: "We host Helios Summit.",
    };
    expect(buildOrganizationJsonLd(org, "https://app.example.com")).toEqual({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Helios Collective",
      url: "https://app.example.com",
      logo: "https://cdn.example.com/logo.png",
      description: "We host Helios Summit.",
    });
    expect(buildWebSiteJsonLd(org, "https://app.example.com")).toEqual({
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "Helios Collective",
      url: "https://app.example.com",
    });
  });

  it("absolutizes a root-relative logo against the origin", () => {
    const jsonLd = buildOrganizationJsonLd(
      { name: "Helios Collective", logoUrl: "/logo.png" },
      "https://app.example.com"
    );
    expect(jsonLd?.logo).toBe("https://app.example.com/logo.png");
  });

  it("omits logo and description when they are absent", () => {
    expect(
      buildOrganizationJsonLd(
        { name: "Helios Collective", logoUrl: null, blurb: "  " },
        "https://app.example.com"
      )
    ).toEqual({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Helios Collective",
      url: "https://app.example.com",
    });
  });

  it("returns null when there is no Organization row", () => {
    expect(buildOrganizationJsonLd(null, "https://app.example.com")).toBeNull();
    expect(buildWebSiteJsonLd(null, "https://app.example.com")).toBeNull();
    expect(
      buildOrganizationJsonLd({ name: "  " }, "https://app.example.com")
    ).toBeNull();
  });
});

describe("stringifyJsonLd", () => {
  it("escapes < so an organizer string cannot break out of the script tag", () => {
    const encoded = stringifyJsonLd({
      name: "Helios </script><script>alert(1)",
    });
    expect(encoded).toContain("\\u003c/script>");
    expect(encoded).not.toContain("</script>");
    expect(JSON.parse(encoded)).toEqual({
      name: "Helios </script><script>alert(1)",
    });
  });
});
