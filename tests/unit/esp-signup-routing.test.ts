/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { reconstructSignupRoutingConfig } from "../../src/lib/esp/signup-routing";

describe("reconstructSignupRoutingConfig (#79)", () => {
  it("returns undefined for null/undefined/non-object input", () => {
    expect(reconstructSignupRoutingConfig(null)).toBeUndefined();
    expect(reconstructSignupRoutingConfig(undefined)).toBeUndefined();
    expect(reconstructSignupRoutingConfig("flow_1")).toBeUndefined();
    expect(reconstructSignupRoutingConfig(42)).toBeUndefined();
  });

  it("returns undefined for an array (arrays are typeof 'object' but not a valid shape)", () => {
    expect(reconstructSignupRoutingConfig(["flow_1"])).toBeUndefined();
  });

  it("returns undefined when newsletterBoxSignupFlowId is missing, blank, or not a string", () => {
    expect(reconstructSignupRoutingConfig({})).toBeUndefined();
    expect(reconstructSignupRoutingConfig({ newsletterBoxSignupFlowId: "" })).toBeUndefined();
    expect(reconstructSignupRoutingConfig({ newsletterBoxSignupFlowId: "   " })).toBeUndefined();
    expect(reconstructSignupRoutingConfig({ newsletterBoxSignupFlowId: 42 })).toBeUndefined();
  });

  it("returns a freshly-reconstructed object with only the recognized field, trimmed", () => {
    expect(
      reconstructSignupRoutingConfig({ newsletterBoxSignupFlowId: "  flow_1  " }),
    ).toEqual({ newsletterBoxSignupFlowId: "flow_1" });
  });

  it("drops every unrecognized property — a canonicalizing parser, not a passthrough (#80-review lesson)", () => {
    const malicious = {
      newsletterBoxSignupFlowId: "flow_1",
      __proto__: { polluted: true },
      apiKey: "sk_should_never_survive",
      arbitraryNestedObject: { anything: "goes" },
    };
    const result = reconstructSignupRoutingConfig(malicious);
    expect(result).toEqual({ newsletterBoxSignupFlowId: "flow_1" });
    expect(Object.keys(result!)).toEqual(["newsletterBoxSignupFlowId"]);
  });
});
