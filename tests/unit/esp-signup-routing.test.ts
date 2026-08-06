/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  reconstructSignupRoutingConfig,
  registrationSignupFlowTags,
} from "../../src/lib/esp/signup-routing";

describe("reconstructSignupRoutingConfig (#79)", () => {
  it("returns undefined for null/undefined/non-object input", () => {
    expect(reconstructSignupRoutingConfig(null)).toBeUndefined();
    expect(reconstructSignupRoutingConfig(undefined)).toBeUndefined();
    expect(reconstructSignupRoutingConfig("flow_1")).toBeUndefined();
    expect(reconstructSignupRoutingConfig(42)).toBeUndefined();
  });

  it("returns undefined for an array", () => {
    expect(reconstructSignupRoutingConfig(["flow_1"])).toBeUndefined();
  });

  it("returns undefined when both flow ids are missing/blank", () => {
    expect(reconstructSignupRoutingConfig({})).toBeUndefined();
    expect(
      reconstructSignupRoutingConfig({ newsletterBoxSignupFlowId: "" }),
    ).toBeUndefined();
    expect(
      reconstructSignupRoutingConfig({ registrationSignupFlowId: "   " }),
    ).toBeUndefined();
  });

  it("drops a non-string value for either field instead of coercing it", () => {
    expect(
      reconstructSignupRoutingConfig({ newsletterBoxSignupFlowId: 42 }),
    ).toBeUndefined();
    expect(
      reconstructSignupRoutingConfig({ registrationSignupFlowId: 42 }),
    ).toBeUndefined();
    expect(
      reconstructSignupRoutingConfig({
        newsletterBoxSignupFlowId: "flow_1",
        registrationSignupFlowId: 42,
      }),
    ).toEqual({ newsletterBoxSignupFlowId: "flow_1" });
  });

  it("keeps newsletter-only config", () => {
    expect(
      reconstructSignupRoutingConfig({
        newsletterBoxSignupFlowId: "  flow_1  ",
      }),
    ).toEqual({ newsletterBoxSignupFlowId: "flow_1" });
  });

  it("keeps registration-only config", () => {
    expect(
      reconstructSignupRoutingConfig({
        registrationSignupFlowId: " flow_reg ",
      }),
    ).toEqual({ registrationSignupFlowId: "flow_reg" });
  });

  it("keeps both fields and drops foreign keys", () => {
    const result = reconstructSignupRoutingConfig({
      newsletterBoxSignupFlowId: "flow_1",
      registrationSignupFlowId: "flow_reg",
      apiKey: "sk_should_never_survive",
      arbitraryNestedObject: { anything: "goes" },
    });
    expect(result).toEqual({
      newsletterBoxSignupFlowId: "flow_1",
      registrationSignupFlowId: "flow_reg",
    });
    expect(Object.keys(result!).sort()).toEqual([
      "newsletterBoxSignupFlowId",
      "registrationSignupFlowId",
    ]);
  });

  it("drops every unrecognized property, including a __proto__ payload — a canonicalizing parser, not a passthrough (#80-review lesson)", () => {
    const malicious = {
      newsletterBoxSignupFlowId: "flow_1",
      __proto__: { polluted: true },
      apiKey: "sk_should_never_survive",
      arbitraryNestedObject: { anything: "goes" },
    };
    const result = reconstructSignupRoutingConfig(malicious);
    expect(result).toEqual({ newsletterBoxSignupFlowId: "flow_1" });
    expect(Object.keys(result!)).toEqual(["newsletterBoxSignupFlowId"]);
    expect(Object.prototype.hasOwnProperty.call(result, "polluted")).toBe(
      false,
    );
    expect((result as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("registrationSignupFlowTags (#79)", () => {
  it("returns empty when no flow", () => {
    expect(registrationSignupFlowTags(null)).toEqual([]);
    expect(registrationSignupFlowTags(undefined)).toEqual([]);
    expect(registrationSignupFlowTags("  ")).toEqual([]);
  });

  it("returns stable tags for automations", () => {
    expect(registrationSignupFlowTags(" flow_abc ")).toEqual([
      "signup-flow:flow_abc",
      "registration-opt-in",
    ]);
  });
});
