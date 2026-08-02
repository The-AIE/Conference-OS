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

/**
 * #987: Beehiiv's real GET/list subscription response returns
 * `custom_fields` as an ARRAY of `{name, value}` objects — the same shape
 * `toCustomFieldsArray()` above already proves for the write side — not a
 * keyed object. `getContact()` previously cast the array directly as
 * `Record<string, string>`, which produced an effectively empty/garbage
 * object on every real read.
 */
describe("BeehiivProvider.getContact() — custom_fields read shape (#987)", () => {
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

  it("parses a realistic Beehiiv array-of-{name,value} response into a keyed record", async () => {
    // Deliberately doesn't set `tags` here: Beehiiv's real subscription
    // response models tags as a plain string array (not `{tag: string}[]`,
    // which is what this file's pre-existing, out-of-scope `contact.tags?
    // .map((t) => t.tag)` code expects) — a separate, unrelated read bug
    // found by cross-vendor review while verifying this fixture against
    // the real API docs, filed as its own issue rather than folded in here
    // (see the driver's notes / DIGEST-QUEUE for the filed issue number).
    // Asserting on `tags` in a #987-scoped test would mask that bug by
    // using the shape the buggy code expects instead of the real one.
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          {
            id: "sub_1",
            email: "a@example.com",
            custom_fields: [
              { name: "organization", value: "Analytical Engines" },
              { name: "ticket_tier", value: "VIP" },
            ],
          },
        ],
      }),
    );
    const provider = makeProvider();

    const contact = await provider.getContact("a@example.com");

    expect(contact).not.toBeNull();
    expect(contact!.customFields).toEqual({
      organization: "Analytical Engines",
      ticket_tier: "VIP",
    });
  });

  it("requests the custom_fields expansion — Beehiiv omits custom_fields entirely without it", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [{ id: "sub_1", email: "a@example.com" }],
      }),
    );
    const provider = makeProvider();

    await provider.getContact("a@example.com");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("expand[]=custom_fields");
  });

  it("returns an empty object when custom_fields is absent", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [{ id: "sub_1", email: "a@example.com" }],
      }),
    );
    const provider = makeProvider();

    const contact = await provider.getContact("a@example.com");

    expect(contact!.customFields).toEqual({});
  });

  it("returns an empty object rather than throwing on a malformed (non-array) custom_fields shape", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          {
            id: "sub_1",
            email: "a@example.com",
            // Malformed / legacy-shaped response — the old keyed-object cast
            // this defensively falls back on rather than crashing.
            custom_fields: { organization: "Analytical Engines" },
          },
        ],
      }),
    );
    const provider = makeProvider();

    const contact = await provider.getContact("a@example.com");

    expect(contact!.customFields).toEqual({});
  });

  it("drops malformed entries (missing/non-string name or value) rather than corrupting the map", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          {
            id: "sub_1",
            email: "a@example.com",
            custom_fields: [
              { name: "organization", value: "Analytical Engines" },
              { name: "bad_value", value: 42 },
              { value: "no name" },
              null,
              "not an object",
            ],
          },
        ],
      }),
    );
    const provider = makeProvider();

    const contact = await provider.getContact("a@example.com");

    expect(contact!.customFields).toEqual({
      organization: "Analytical Engines",
    });
  });

  it("safely handles a '__proto__'-named custom field as a genuine own property, not a prototype write", async () => {
    // A genuine own "__proto__" property can only be constructed via
    // JSON.parse (or Object.fromEntries) of a string — a `{ __proto__: ... }`
    // object literal in source sets the prototype instead. Round-trip
    // through JSON.parse to build a realistic "attacker-controlled API
    // response" payload the same way a real HTTP response body would arrive.
    const maliciousFields = JSON.parse(
      '[{"name": "__proto__", "value": "polluted"}, {"name": "organization", "value": "Analytical Engines"}]',
    );
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          {
            id: "sub_1",
            email: "a@example.com",
            custom_fields: maliciousFields,
          },
        ],
      }),
    );
    const provider = makeProvider();

    const contact = await provider.getContact("a@example.com");

    expect(Object.getPrototypeOf(contact!.customFields)).toBe(
      Object.prototype,
    );
    expect(Object.hasOwn(contact!.customFields, "__proto__")).toBe(true);
    expect(contact!.customFields.organization).toBe("Analytical Engines");
  });
});

/**
 * Beehiiv's real subscription response models `tags` as a plain array of
 * strings, not an array of `{ tag: string }` objects — `getContact()`'s
 * old `contact.tags?.map((t) => t.tag)` against a real response mapped
 * every string to `undefined` instead of the real tag name (#1016, found
 * during #987/PR #1014's own review chain and deliberately filed
 * separately rather than folded into that PR).
 */
describe("BeehiivProvider — getContact() tags shape (#1016)", () => {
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

  it("parses Beehiiv's real string-array tags response into EspContact.tags", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          {
            id: "sub_1",
            email: "a@example.com",
            tags: ["Premium", "Basic", "Active", "Engaged"],
          },
        ],
      }),
    );
    const provider = makeProvider();

    const contact = await provider.getContact("a@example.com");

    expect(contact?.tags).toEqual(["Premium", "Basic", "Active", "Engaged"]);
  });

  it("returns an empty array when tags is absent from the response", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [{ id: "sub_1", email: "a@example.com" }],
      }),
    );
    const provider = makeProvider();

    const contact = await provider.getContact("a@example.com");

    expect(contact?.tags).toEqual([]);
  });

  it("returns an empty array rather than throwing when tags is a malformed non-array shape", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          {
            id: "sub_1",
            email: "a@example.com",
            tags: { tag: "General" },
          },
        ],
      }),
    );
    const provider = makeProvider();

    const contact = await provider.getContact("a@example.com");

    expect(contact?.tags).toEqual([]);
  });

  it("drops malformed individual entries rather than throwing or keeping them", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: [
          {
            id: "sub_1",
            email: "a@example.com",
            tags: ["Premium", { tag: "Basic" }, null, 42, "Active"],
          },
        ],
      }),
    );
    const provider = makeProvider();

    const contact = await provider.getContact("a@example.com");

    expect(contact?.tags).toEqual(["Premium", "Active"]);
  });
});
