/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  CUSTOM_QUESTION_MAPPING_ENABLED,
  MAX_FIELD_MAPPINGS,
  MAX_VALUE_MAP_ENTRIES,
  STATIC_SOURCE_FIELDS,
  applyFieldMapping,
  buildSourceData,
  buildSourceFieldCatalog,
  reconstructPlausibleFieldMappingsArray,
  parseStoredFieldMappings,
  validateFieldMappingInput,
  type FieldMappingRule,
} from "../../src/lib/esp/field-mapping";

describe("CUSTOM_QUESTION_MAPPING_ENABLED", () => {
  it("is off pending Mark's consent decision (#80 code review round 6)", () => {
    // Every production call site (sync.ts, esp/actions.ts x2, esp/page.tsx)
    // gates on this flag. If this test starts failing because someone
    // flipped it, that's a real decision that needs to have been made
    // deliberately, not a silent default change.
    expect(CUSTOM_QUESTION_MAPPING_ENABLED).toBe(false);
  });
});

describe("buildSourceFieldCatalog", () => {
  it("includes the static fields plus each active question, prefixed", () => {
    const catalog = buildSourceFieldCatalog([
      { id: "q1", label: "Dietary restrictions" },
      { id: "q2", label: "T-shirt size" },
    ]);

    expect(catalog).toEqual([
      ...STATIC_SOURCE_FIELDS,
      { key: "question:q1", label: "Dietary restrictions", kind: "question" },
      { key: "question:q2", label: "T-shirt size", kind: "question" },
    ]);
  });

  it("returns just the static fields when there are no questions", () => {
    expect(buildSourceFieldCatalog([])).toEqual(STATIC_SOURCE_FIELDS);
  });

  it("never includes organization/jobTitle/eventSlug — already hardcoded by every provider", () => {
    const catalog = buildSourceFieldCatalog([]);
    const keys = catalog.map((f) => f.key);
    expect(keys).not.toContain("organization");
    expect(keys).not.toContain("jobTitle");
    expect(keys).not.toContain("eventSlug");
    expect(keys).not.toContain("email");
    expect(keys).not.toContain("phone");
  });
});

describe("buildSourceData", () => {
  it("stringifies checkInAt presence and passes ticket type through", () => {
    const checkedIn = buildSourceData({
      ticketType: { name: "VIP" },
      checkInAt: new Date("2026-08-01T10:00:00Z"),
      answers: [],
    });
    expect(checkedIn.ticketTypeName).toBe("VIP");
    expect(checkedIn.checkedIn).toBe("true");

    const notCheckedIn = buildSourceData({
      ticketType: { name: "General" },
      checkInAt: null,
      answers: [],
    });
    expect(notCheckedIn.checkedIn).toBe("false");
  });

  it("flattens answers into question:<id> keys, stringifying non-string values", () => {
    const data = buildSourceData({
      ticketType: { name: "General" },
      checkInAt: null,
      answers: [
        { questionId: "q1", value: "Vegan" },
        { questionId: "q2", value: true },
        { questionId: "q3", value: 42 },
        { questionId: "q4", value: ["a", "b"] },
        { questionId: "q5", value: null },
      ],
    });

    expect(data["question:q1"]).toBe("Vegan");
    expect(data["question:q2"]).toBe("true");
    expect(data["question:q3"]).toBe("42");
    expect(data["question:q4"]).toBe('["a","b"]');
    expect(data["question:q5"]).toBe("");
  });
});

describe("applyFieldMapping", () => {
  it("copies a mapped source field to its target key", () => {
    const result = applyFieldMapping(
      { ticketTypeName: "VIP" },
      [{ id: "r1", source: "ticketTypeName", target: "ticket_tier", transform: "copy" }],
    );
    expect(result).toEqual({ ticket_tier: "VIP" });
  });

  it("substitutes via valueMap for mapValues, falling back to the raw value when unmapped", () => {
    const rules: FieldMappingRule[] = [
      {
        id: "r1",
        source: "question:q1",
        target: "diet_flag",
        transform: "mapValues",
        valueMap: { Vegan: "V", Vegetarian: "VG" },
      },
    ];
    expect(
      applyFieldMapping({ "question:q1": "Vegan" }, rules),
    ).toEqual({ diet_flag: "V" });
    expect(
      applyFieldMapping({ "question:q1": "Keto" }, rules),
    ).toEqual({ diet_flag: "Keto" });
  });

  it("falls back to the raw value for a prototype-inherited key, never crashing (#80 code review)", () => {
    // A malicious/coincidental attendee answer equal to an Object.prototype
    // member name (toString, constructor, hasOwnProperty, __proto__) must
    // never resolve the inherited member instead of `undefined` — that
    // would bypass the `?? rawValue` fallback and crash `.slice()` on a
    // non-string.
    const rules: FieldMappingRule[] = [
      {
        id: "r1",
        source: "question:q1",
        target: "diet_flag",
        transform: "mapValues",
        valueMap: { Vegan: "V" },
      },
    ];
    for (const dangerous of ["toString", "constructor", "hasOwnProperty", "__proto__"]) {
      expect(() =>
        applyFieldMapping({ "question:q1": dangerous }, rules),
      ).not.toThrow();
      expect(applyFieldMapping({ "question:q1": dangerous }, rules)).toEqual({
        diet_flag: dangerous,
      });
    }
  });

  it("still applies an explicit mapping FOR a prototype-name key when the valueMap owns it", () => {
    const rules: FieldMappingRule[] = [
      {
        id: "r1",
        source: "question:q1",
        target: "diet_flag",
        transform: "mapValues",
        valueMap: { toString: "flagged" },
      },
    ];
    expect(
      applyFieldMapping({ "question:q1": "toString" }, rules),
    ).toEqual({ diet_flag: "flagged" });
  });

  it("skips rules whose source is absent from the source data (deleted question)", () => {
    const result = applyFieldMapping(
      { ticketTypeName: "VIP" },
      [{ id: "r1", source: "question:deleted", target: "x", transform: "copy" }],
    );
    expect(result).toEqual({});
  });

  it("applies rules in order, last write wins on a shared target", () => {
    const result = applyFieldMapping(
      { ticketTypeName: "VIP", checkedIn: "true" },
      [
        { id: "r1", source: "ticketTypeName", target: "x", transform: "copy" },
        { id: "r2", source: "checkedIn", target: "x", transform: "copy" },
      ],
    );
    expect(result).toEqual({ x: "true" });
  });

  it("truncates values to the max length rather than crashing", () => {
    const long = "a".repeat(1000);
    const result = applyFieldMapping(
      { "question:q1": long },
      [{ id: "r1", source: "question:q1", target: "x", transform: "copy" }],
    );
    expect(result.x.length).toBe(500);
  });
});

describe("parseStoredFieldMappings — defensive read", () => {
  const allowed = new Set(["ticketTypeName", "checkedIn"]);

  it("returns [] for non-array input", () => {
    expect(parseStoredFieldMappings(undefined, allowed)).toEqual([]);
    expect(parseStoredFieldMappings(null, allowed)).toEqual([]);
    expect(parseStoredFieldMappings("nope", allowed)).toEqual([]);
    expect(parseStoredFieldMappings({}, allowed)).toEqual([]);
  });

  it("drops entries with an unknown source instead of throwing", () => {
    const parsed = parseStoredFieldMappings(
      [
        { id: "r1", source: "ticketTypeName", target: "x", transform: "copy" },
        { id: "r2", source: "question:deleted", target: "y", transform: "copy" },
      ],
      allowed,
    );
    expect(parsed).toEqual([
      { id: "r1", source: "ticketTypeName", target: "x", transform: "copy" },
    ]);
  });

  it("drops entries with an invalid target key pattern", () => {
    const parsed = parseStoredFieldMappings(
      [{ id: "r1", source: "ticketTypeName", target: "not valid!", transform: "copy" }],
      allowed,
    );
    expect(parsed).toEqual([]);
  });

  it("drops entries targeting a reserved key (organization/job_title/event_slug — #80 code review)", () => {
    for (const reserved of ["organization", "job_title", "event_slug"]) {
      const parsed = parseStoredFieldMappings(
        [{ id: "r1", source: "ticketTypeName", target: reserved, transform: "copy" }],
        allowed,
      );
      expect(parsed).toEqual([]);
    }
  });

  it("drops mapValues entries with a missing or malformed valueMap", () => {
    const parsed = parseStoredFieldMappings(
      [
        { id: "r1", source: "ticketTypeName", target: "x", transform: "mapValues" },
        { id: "r2", source: "ticketTypeName", target: "y", transform: "mapValues", valueMap: "nope" },
        { id: "r3", source: "ticketTypeName", target: "z", transform: "mapValues", valueMap: {} },
      ],
      allowed,
    );
    expect(parsed).toEqual([]);
  });

  it("keeps a valid mapValues entry", () => {
    const parsed = parseStoredFieldMappings(
      [
        {
          id: "r1",
          source: "ticketTypeName",
          target: "x",
          transform: "mapValues",
          valueMap: { VIP: "vip" },
        },
      ],
      allowed,
    );
    expect(parsed).toEqual([
      {
        id: "r1",
        source: "ticketTypeName",
        target: "x",
        transform: "mapValues",
        valueMap: { VIP: "vip" },
      },
    ]);
  });

  it("caps at MAX_FIELD_MAPPINGS entries", () => {
    const raw = Array.from({ length: MAX_FIELD_MAPPINGS + 10 }, (_, i) => ({
      id: `r${i}`,
      source: "ticketTypeName",
      target: `t${i}`,
      transform: "copy",
    }));
    const parsed = parseStoredFieldMappings(raw, allowed);
    expect(parsed).toHaveLength(MAX_FIELD_MAPPINGS);
  });

  it("drops non-object entries and entries missing an id", () => {
    const parsed = parseStoredFieldMappings(
      [null, "x", 5, { source: "ticketTypeName", target: "x", transform: "copy" }],
      allowed,
    );
    expect(parsed).toEqual([]);
  });
});

describe("validateFieldMappingInput — strict write validation", () => {
  const allowed = new Set(["ticketTypeName", "checkedIn"]);

  it("accepts a valid mapping list", () => {
    const result = validateFieldMappingInput(
      [{ id: "r1", source: "ticketTypeName", target: "ticket_tier", transform: "copy" }],
      allowed,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.mappings).toHaveLength(1);
    }
  });

  it("rejects a non-array payload", () => {
    const result = validateFieldMappingInput({}, allowed);
    expect(result.ok).toBe(false);
  });

  it("rejects more than MAX_FIELD_MAPPINGS rows", () => {
    const raw = Array.from({ length: MAX_FIELD_MAPPINGS + 1 }, (_, i) => ({
      id: `r${i}`,
      source: "ticketTypeName",
      target: `t${i}`,
      transform: "copy",
    }));
    const result = validateFieldMappingInput(raw, allowed);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/maximum/i);
    }
  });

  it("rejects an unknown source field with a specific row-numbered error", () => {
    const result = validateFieldMappingInput(
      [{ id: "r1", source: "not-a-real-field", target: "x", transform: "copy" }],
      allowed,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("row 1");
    }
  });

  it("rejects an invalid target key pattern", () => {
    const result = validateFieldMappingInput(
      [{ id: "r1", source: "ticketTypeName", target: "has space", transform: "copy" }],
      allowed,
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a reserved target key that every ESP provider already hardcodes (#80 code review)", () => {
    for (const reserved of ["organization", "job_title", "event_slug"]) {
      const result = validateFieldMappingInput(
        [{ id: "r1", source: "ticketTypeName", target: reserved, transform: "copy" }],
        allowed,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/already sent/);
      }
    }
  });

  it("rejects a target key starting with a digit", () => {
    const result = validateFieldMappingInput(
      [{ id: "r1", source: "ticketTypeName", target: "1bad", transform: "copy" }],
      allowed,
    );
    expect(result.ok).toBe(false);
  });

  it("rejects duplicate target keys across rows", () => {
    const result = validateFieldMappingInput(
      [
        { id: "r1", source: "ticketTypeName", target: "x", transform: "copy" },
        { id: "r2", source: "checkedIn", target: "x", transform: "copy" },
      ],
      allowed,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/already used/);
    }
  });

  it("rejects mapValues without a valueMap", () => {
    const result = validateFieldMappingInput(
      [{ id: "r1", source: "ticketTypeName", target: "x", transform: "mapValues" }],
      allowed,
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a valueMap exceeding MAX_VALUE_MAP_ENTRIES", () => {
    const valueMap: Record<string, string> = {};
    for (let i = 0; i < MAX_VALUE_MAP_ENTRIES + 1; i++) {
      valueMap[`k${i}`] = `v${i}`;
    }
    const result = validateFieldMappingInput(
      [{ id: "r1", source: "ticketTypeName", target: "x", transform: "mapValues", valueMap }],
      allowed,
    );
    expect(result.ok).toBe(false);
  });

  it("rejects an unknown transform", () => {
    const result = validateFieldMappingInput(
      [{ id: "r1", source: "ticketTypeName", target: "x", transform: "concat" }],
      allowed,
    );
    expect(result.ok).toBe(false);
  });
});

describe("reconstructPlausibleFieldMappingsArray (#80 code review rounds 6-7)", () => {
  it("reconstructs a well-formed rule array", () => {
    expect(
      reconstructPlausibleFieldMappingsArray([
        { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
        {
          id: "r2",
          source: "checkedIn",
          target: "flag",
          transform: "mapValues",
          valueMap: { true: "yes" },
        },
      ]),
    ).toEqual([
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
      {
        id: "r2",
        source: "checkedIn",
        target: "flag",
        transform: "mapValues",
        valueMap: { true: "yes" },
      },
    ]);
  });

  it("accepts an empty array", () => {
    expect(reconstructPlausibleFieldMappingsArray([])).toEqual([]);
  });

  it("returns null for a non-array", () => {
    expect(reconstructPlausibleFieldMappingsArray({})).toBeNull();
    expect(reconstructPlausibleFieldMappingsArray(null)).toBeNull();
    expect(reconstructPlausibleFieldMappingsArray("nope")).toBeNull();
  });

  it("returns null for an array containing an arbitrary object smuggled in as an element", () => {
    // The exact round-6 bypass: a plain Array.isArray() check alone
    // would have accepted this and preserved it verbatim.
    expect(
      reconstructPlausibleFieldMappingsArray([
        { settings: { databaseUrl: "postgres://secret" } },
      ]),
    ).toBeNull();
  });

  it("returns null for an array mixing one valid rule with one malformed element", () => {
    expect(
      reconstructPlausibleFieldMappingsArray([
        { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
        { nope: true },
      ]),
    ).toBeNull();
  });

  it("returns null for a mapValues rule with a malformed valueMap", () => {
    expect(
      reconstructPlausibleFieldMappingsArray([
        { id: "r1", source: "ticketTypeName", target: "tier", transform: "mapValues", valueMap: "nope" },
      ]),
    ).toBeNull();
  });

  it("returns null for an array longer than MAX_FIELD_MAPPINGS", () => {
    const raw = Array.from({ length: MAX_FIELD_MAPPINGS + 1 }, (_, i) => ({
      id: `r${i}`,
      source: "ticketTypeName",
      target: `t${i}`,
      transform: "copy",
    }));
    expect(reconstructPlausibleFieldMappingsArray(raw)).toBeNull();
  });

  it("drops an extra, unrelated property on an otherwise-valid rule (#80 code review round 7)", () => {
    // Round 7's bypass: every REQUIRED field present and correctly typed
    // is not the same as "has ONLY those fields" — a boolean shape check
    // that then preserves the original object verbatim lets an extra
    // property (here, a nested secret) ride along unnoticed.
    const result = reconstructPlausibleFieldMappingsArray([
      {
        id: "r1",
        source: "ticketTypeName",
        target: "tier",
        transform: "copy",
        settings: { databaseUrl: "postgres://secret" },
      },
    ]);
    expect(result).toEqual([
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    expect(result?.[0]).not.toHaveProperty("settings");
  });

  it("drops a valueMap smuggled onto a copy-transform rule (#80 code review round 7)", () => {
    const result = reconstructPlausibleFieldMappingsArray([
      {
        id: "r1",
        source: "ticketTypeName",
        target: "tier",
        transform: "copy",
        valueMap: { secret: "postgres://leak" },
      },
    ]);
    expect(result).toEqual([
      { id: "r1", source: "ticketTypeName", target: "tier", transform: "copy" },
    ]);
    expect(result?.[0]).not.toHaveProperty("valueMap");
  });

  it("rebuilds the valueMap as a fresh object, safe against a literal '__proto__' key (#80 code review round 7)", () => {
    // `{ __proto__: "special" }` object-literal SYNTAX sets the
    // prototype rather than creating an own property (a different
    // mechanism than the bug this guards against) — JSON.parse instead
    // creates a genuine OWN "__proto__" property, matching how this data
    // actually arrives (a JSON request body), which is the shape that
    // could otherwise defeat a naive `map[key] = value` reconstruction.
    const valueMapWithProtoKey = JSON.parse(
      '{"__proto__":"special","VIP":"vip"}',
    );
    const result = reconstructPlausibleFieldMappingsArray([
      {
        id: "r1",
        source: "ticketTypeName",
        target: "tier",
        transform: "mapValues",
        valueMap: valueMapWithProtoKey,
      },
    ]);
    expect(result).not.toBeNull();
    const rebuilt = result![0].valueMap!;
    expect(Object.getPrototypeOf(rebuilt)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(rebuilt, "__proto__")).toBe(
      true,
    );
    expect(rebuilt.__proto__).toBe("special");
    expect(rebuilt.VIP).toBe("vip");
  });
});
