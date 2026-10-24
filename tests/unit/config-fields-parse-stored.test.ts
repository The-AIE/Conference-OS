/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import {
  INTEGRATION_CONFIG_FIELDS,
  buildKeyedMap,
  getConfigFieldsForIntegration,
  isSecretLookingConfigKey,
  parseStoredIntegrationConfig,
  preserveKnownConfigKeys,
} from "@/lib/integrations/config-fields";

// #988: parseStoredIntegrationConfig had no allowlist/secret-key filtering
// on read, unlike sanitizeIntegrationConfig (the write-side choke point).
// These tests prove the read side now agrees with the write side about
// what's a legitimate persisted key for a given integration.
describe("parseStoredIntegrationConfig", () => {
  // Number-value coercion is a separate concern, tested on its own below
  // ("coerces a finite number to a trimmed string...") — this test covers
  // only the string case (round 3 review: the original title claimed both).
  it("keeps allowlisted string values for a known integration", () => {
    const result = parseStoredIntegrationConfig(
      {
        fromEmail: "events@example.com",
        fromName: "ConferenceOS Events",
      },
      "resend",
    );
    expect(result).toEqual({
      fromEmail: "events@example.com",
      fromName: "ConferenceOS Events",
    });
  });

  // `apiKey`/`webhookUrl` are dropped here by the allowlist check alone
  // (neither is a resend field) — this test proves the combined output
  // drops these two KEY names, for whichever reason. It does NOT prove a
  // value-content guarantee: this function filters by key name only, so a
  // secret-looking VALUE stored under an otherwise-legitimate allowlisted
  // key (e.g. `fromName: "sk_live_..."`) passes through untouched — that's
  // a real, deliberate scope limit (a plain value can never be told apart
  // from an org's legitimate non-secret text), not a gap this test claims
  // to cover. `isSecretLookingConfigKey()` itself already has dedicated
  // true/false coverage in integration-config-actions.test.ts (cross-
  // vendor review, #988 PR #1012 round 1 flagged the original title as
  // overclaiming what's isolated; round 2 flagged this rewritten title as
  // still overclaiming key-vs-value scope — both addressed here).
  it("drops the apiKey/webhookUrl key names regardless of which check catches them", () => {
    const result = parseStoredIntegrationConfig(
      {
        fromEmail: "events@example.com",
        apiKey: "sk_live_super_secret_do_not_store_999",
        webhookUrl: "https://evil.example.com/hook?token=abc",
      },
      "resend",
    );
    expect(result).toEqual({ fromEmail: "events@example.com" });
    expect(JSON.stringify(result)).not.toContain("sk_live_");
  });

  it("invariant: no field key registered in INTEGRATION_CONFIG_FIELDS is itself secret-looking", () => {
    // No integration in INTEGRATION_CONFIG_FIELDS registers a secret-shaped
    // field key today (by design — an allowlisted-and-secret-shaped key
    // would be a contradiction sanitizeIntegrationConfig could never
    // legitimately write). This is a static registry check, not a call
    // through parseStoredIntegrationConfig — assert the invariant directly
    // so a future registry edit that violated it fails loudly here rather
    // than silently reintroducing the risk this whole function exists to
    // avoid.
    for (const fields of Object.values(INTEGRATION_CONFIG_FIELDS)) {
      for (const field of fields) {
        expect(isSecretLookingConfigKey(field.key)).toBe(false);
      }
    }
  });

  it("drops a key not on the target integration's own allowlist, even if it's a plain non-secret string", () => {
    const result = parseStoredIntegrationConfig(
      {
        fromEmail: "events@example.com",
        // Not a resend field — belongs to monday's registry, not resend's.
        boardId: "1234567890",
        // Never registered anywhere.
        someFutureField: "whatever",
      },
      "resend",
    );
    expect(result).toEqual({ fromEmail: "events@example.com" });
  });

  it("scopes the allowlist per integration id — the same key name is honored for monday, rejected for twenty", () => {
    const stored = { boardId: "42", peopleObjectName: "contacts" };
    expect(parseStoredIntegrationConfig(stored, "monday")).toEqual({
      boardId: "42",
    });
    expect(parseStoredIntegrationConfig(stored, "twenty")).toEqual({
      peopleObjectName: "contacts",
    });
  });

  it("falls back to the generic notes field for an unknown integration id", () => {
    const result = parseStoredIntegrationConfig(
      { notes: "internal note", secretToken: "should-not-appear" },
      "some-future-integration-nobody-registered-yet",
    );
    expect(result).toEqual({ notes: "internal note" });
  });

  it("does not crash and falls back to generic fields for a prototype-collision integration id (cross-vendor review, #988 PR #1012 round 1)", () => {
    // `EventIntegration.integrationId` is an unconstrained string. A plain
    // bracket lookup on INTEGRATION_CONFIG_FIELDS for "constructor" would
    // resolve to the INHERITED Object.prototype.constructor function
    // (not undefined), so `?? GENERIC_CONFIG_FIELDS` never triggers and a
    // downstream `.map()` throws. getConfigFieldsForIntegration must use
    // an own-property check, not a bare `[]` lookup.
    for (const collidingId of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      expect(() => getConfigFieldsForIntegration(collidingId)).not.toThrow();
      expect(getConfigFieldsForIntegration(collidingId)).toBe(
        getConfigFieldsForIntegration("some-truly-unknown-id"),
      );
      expect(() =>
        parseStoredIntegrationConfig({ notes: "hi" }, collidingId),
      ).not.toThrow();
      expect(parseStoredIntegrationConfig({ notes: "hi" }, collidingId)).toEqual({
        notes: "hi",
      });
    }
  });

  it("coerces a finite number to a trimmed string for an allowlisted key", () => {
    const result = parseStoredIntegrationConfig({ boardId: 42 }, "monday");
    expect(result).toEqual({ boardId: "42" });
  });

  it("returns an empty object for non-object, null, or array input", () => {
    expect(parseStoredIntegrationConfig(null, "resend")).toEqual({});
    expect(parseStoredIntegrationConfig(undefined, "resend")).toEqual({});
    expect(parseStoredIntegrationConfig(["not", "an", "object"], "resend")).toEqual(
      {},
    );
    expect(parseStoredIntegrationConfig("a string", "resend")).toEqual({});
  });
});

// #988 PR #1012 round 2: preserveKnownConfigKeys() has the identical
// unconstrained-integrationId registry-lookup shape as
// getConfigFieldsForIntegration() above, on BOTH its own registry
// (KNOWN_FOREIGN_CONFIG_KEYS) and the per-integration foreign-key object
// that lookup returns — found by cross-vendor review auditing every
// sibling lookup in this same file for the same collision class.
describe("preserveKnownConfigKeys", () => {
  it("preserves a legitimate foreign structural key (beehiiv fieldMappings) unchanged", () => {
    const mapping = [
      { id: "rule-1", source: "ticketType", target: "custom_1", transform: "copy" },
    ];
    const result = preserveKnownConfigKeys(
      { fieldMappings: mapping, notes: "kept too" },
      "beehiiv",
    );
    expect(result.fieldMappings).toEqual(mapping);
    expect(result.notes).toBe("kept too");
  });

  it("does not crash, and does not preserve anything, for a prototype-collision integration id with no registered foreign registry", () => {
    // "beehiiv" is the only entry in KNOWN_FOREIGN_CONFIG_KEYS today. A
    // bare bracket lookup for "constructor" would resolve to the INHERITED
    // Object function instead of undefined, so `?? {}` never triggers.
    for (const collidingId of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      expect(() =>
        preserveKnownConfigKeys({ fieldMappings: [{ x: 1 }] }, collidingId),
      ).not.toThrow();
      expect(
        preserveKnownConfigKeys({ fieldMappings: [{ x: 1 }] }, collidingId),
      ).toEqual({});
    }
  });

  it("does not crash, and does not treat an inherited member as a registered parser, for a prototype-collision KEY inside a real foreign registry", () => {
    // Same collision class, one level deeper: `key` comes straight from
    // the stored JSON's own keys, so a row with `{ constructor: "x" }` (or
    // toString/hasOwnProperty/__proto__) hits foreignRegistry[key] against
    // the REAL "beehiiv" registry object, not a lookup miss.
    for (const collidingKey of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      const stored = { [collidingKey]: "whatever", notes: "kept" };
      expect(() => preserveKnownConfigKeys(stored, "beehiiv")).not.toThrow();
      const result = preserveKnownConfigKeys(stored, "beehiiv");
      expect(result).toEqual({ notes: "kept" });
    }
  });

  it("preserves a canonical cfpSubmissionTags list and drops a malformed one (#2309)", () => {
    const kept = preserveKnownConfigKeys(
      {
        cfpSubmissionTags: ["  2027 Speaker Submissions  ", "2027 Speaker Submissions", "Alumni"],
        signupRouting: {
          registrationSignupFlowId: "flow_reg",
          apiKey: "must-not-survive",
        },
        notes: "kept",
      },
      "beehiiv",
    );
    expect(kept.cfpSubmissionTags).toEqual(["2027 Speaker Submissions", "Alumni"]);
    expect(kept.signupRouting).toEqual({ registrationSignupFlowId: "flow_reg" });
    expect(kept.notes).toBe("kept");
    expect(JSON.stringify(kept)).not.toMatch(/must-not-survive|apiKey/);

    expect(() =>
      preserveKnownConfigKeys(
        { cfpSubmissionTags: { tag: "nope" }, notes: "kept" },
        "beehiiv",
      ),
    ).not.toThrow();
    expect(
      preserveKnownConfigKeys(
        { cfpSubmissionTags: { tag: "nope" }, notes: "kept" },
        "beehiiv",
      ),
    ).toEqual({ notes: "kept" });
    expect(
      preserveKnownConfigKeys(
        { cfpSubmissionTags: ["Alpha", 1], notes: "kept" },
        "beehiiv",
      ),
    ).toEqual({ notes: "kept" });
  });

  it("does not preserve cfpSubmissionTags when the caller is about to write that key (#2309)", () => {
    const result = preserveKnownConfigKeys(
      {
        cfpSubmissionTags: ["Old"],
        signupRouting: { newsletterBoxSignupFlowId: "flow_1" },
      },
      "beehiiv",
      new Set(["cfpSubmissionTags"]),
    );
    expect(result.cfpSubmissionTags).toBeUndefined();
    expect(result.signupRouting).toEqual({ newsletterBoxSignupFlowId: "flow_1" });
  });
});

// #988 PR #1012 round 3: the first attempted fix for the same collision
// class in integrations/page.tsx (Object.create(null)) was itself wrong —
// this repo's installed React/Next RSC flight serializer rejects a
// null-prototype object as Client Component props. These tests assert the
// two properties buildKeyedMap() actually needs to satisfy, without
// depending on React's internals directly (which would make the test
// brittle across version bumps): a real own "__proto__" property with the
// right value, AND a genuinely plain (Object.prototype-based) result.
describe("buildKeyedMap", () => {
  it("builds a normal key -> value map for ordinary keys", () => {
    const rows = [
      { id: "a", enabled: true },
      { id: "b", enabled: false },
    ];
    const result = buildKeyedMap(
      rows,
      (row) => row.id,
      (row) => row.enabled,
    );
    expect(result).toEqual({ a: true, b: false });
  });

  it("keeps a later duplicate key's value (matches a bracket-assignment loop's last-wins semantics)", () => {
    const rows = [
      { id: "a", enabled: false },
      { id: "a", enabled: true },
    ];
    const result = buildKeyedMap(
      rows,
      (row) => row.id,
      (row) => row.enabled,
    );
    expect(result).toEqual({ a: true });
  });

  it("stores a prototype-collision key as a genuine OWN property, not the object's actual prototype", () => {
    const configValue = { fromEmail: "events@example.com" };
    const rows = [{ id: "__proto__", config: configValue }];
    const result = buildKeyedMap(
      rows,
      (row) => row.id,
      (row) => row.config,
    );
    // The whole point: a bracket-assignment loop (`map[row.id] = value`)
    // would have repointed `result`'s ACTUAL prototype to configValue
    // instead of creating an own "__proto__" key — confirm neither
    // happened.
    expect(Object.hasOwn(result, "__proto__")).toBe(true);
    expect(result.__proto__).toEqual(configValue);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });

  it("produces a plain, Object.prototype-based result even for other collision key names (constructor/toString/hasOwnProperty)", () => {
    for (const collidingId of ["constructor", "toString", "hasOwnProperty"]) {
      const rows = [{ id: collidingId, enabled: true }];
      const result = buildKeyedMap(
        rows,
        (row) => row.id,
        (row) => row.enabled,
      );
      expect(Object.hasOwn(result, collidingId)).toBe(true);
      expect(result[collidingId]).toBe(true);
      expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    }
  });
});
