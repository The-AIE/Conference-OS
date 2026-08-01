/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BeehiivProvider } from "../../src/lib/esp/providers/beehiiv";

/**
 * Beehiiv's real API expects `custom_fields` as an ARRAY of `{name, value}`
 * objects for both create and update — verified against
 * https://developers.beehiiv.com/api-reference/subscriptions/create and
 * .../subscriptions/patch during #80's cross-vendor review. This file
 * proves the actual HTTP request body matches that contract (the pre-#80
 * code sent a keyed object instead, which Beehiiv's own docs say is
 * silently discarded).
 */

function jsonResponse(body: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 422,
    json: async () => body,
  } as Response;
}

describe("BeehiivProvider — custom_fields wire format (#80)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function makeProvider() {
    return new BeehiivProvider({
      apiKey: "test-key",
      publicationId: "pub_test",
    });
  }

  it("addContact sends custom_fields as an array of {name, value}, not a keyed object", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ data: { id: "sub_1", email: "a@example.com" } }),
    );
    const provider = makeProvider();

    await provider.addContact({
      email: "a@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      organization: "Analytical Engines",
      jobTitle: "Engineer",
      eventSlug: "test-event",
      tags: ["General"],
      customFields: { ticket_tier: "VIP" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body as string);

    expect(Array.isArray(body.custom_fields)).toBe(true);
    expect(body.custom_fields).toEqual(
      expect.arrayContaining([
        { name: "organization", value: "Analytical Engines" },
        { name: "job_title", value: "Engineer" },
        { name: "event_slug", value: "test-event" },
        { name: "ticket_tier", value: "VIP" },
      ]),
    );
  });

  it("updateContact sends custom_fields as an array of {name, value}", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          data: [{ id: "sub_1", email: "a@example.com" }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ data: { id: "sub_1", email: "a@example.com" } }),
      );
    const provider = makeProvider();

    await provider.updateContact({
      email: "a@example.com",
      customFields: { diet_flag: "veg" },
    });

    const patchCall = fetchMock.mock.calls.find(
      ([, init]) => init.method === "PATCH",
    );
    expect(patchCall).toBeDefined();
    const body = JSON.parse((patchCall![1].body as string));
    expect(body.custom_fields).toEqual([{ name: "diet_flag", value: "veg" }]);
  });

  it("addContact omits undefined optional fields rather than sending them as literal 'undefined'", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ data: { id: "sub_1", email: "a@example.com" } }),
    );
    const provider = makeProvider();

    await provider.addContact({
      email: "a@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      eventSlug: "test-event",
      tags: [],
      // organization/jobTitle omitted entirely
    });

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body as string);
    const names = (body.custom_fields as Array<{ name: string }>).map(
      (f) => f.name,
    );
    expect(names).not.toContain("organization");
    expect(names).not.toContain("job_title");
    expect(names).toContain("event_slug");
  });
});
