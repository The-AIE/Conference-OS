/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  findMalformedValueMapLines,
  textToValueMap,
} from "../../src/app/(admin)/organizer/events/[slug]/esp/field-mapping-editor";

describe("findMalformedValueMapLines (#80 code review round 6)", () => {
  it("returns [] for well-formed lines", () => {
    expect(findMalformedValueMapLines("Yes=confirmed\nNo=declined")).toEqual(
      [],
    );
  });

  it("returns [] for blank lines mixed in", () => {
    expect(findMalformedValueMapLines("Yes=confirmed\n\n\nNo=declined")).toEqual(
      [],
    );
  });

  it("flags a line with no '=' by 1-based line number", () => {
    expect(findMalformedValueMapLines("Yes=confirmed\nNo declined")).toEqual([
      2,
    ]);
  });

  it("flags a line whose '=' is at position 0 (empty 'from')", () => {
    expect(findMalformedValueMapLines("=confirmed")).toEqual([1]);
  });

  it("flags every malformed line, not just the first", () => {
    expect(
      findMalformedValueMapLines("bad one\nYes=confirmed\nbad two"),
    ).toEqual([1, 3]);
  });

  it("does not flag a syntactically valid __proto__ line — it's textToValueMap's job to handle it safely, not this function's to reject it", () => {
    expect(findMalformedValueMapLines("__proto__=special")).toEqual([]);
  });
});

describe("textToValueMap (#80 code review rounds 6-7)", () => {
  it("parses well-formed from=to lines", () => {
    expect(textToValueMap("Yes=confirmed\nNo=declined")).toEqual({
      Yes: "confirmed",
      No: "declined",
    });
  });

  it("trims whitespace around from/to", () => {
    expect(textToValueMap("  Yes  =  confirmed  ")).toEqual({
      Yes: "confirmed",
    });
  });

  it("skips blank lines", () => {
    expect(textToValueMap("Yes=confirmed\n\n\nNo=declined")).toEqual({
      Yes: "confirmed",
      No: "declined",
    });
  });

  it("safely stores a literal '__proto__' key as a genuine own entry instead of silently vanishing (#80 code review round 7)", () => {
    // Assigning via plain bracket notation (`map["__proto__"] = value`)
    // hits Object.prototype's exotic accessor setter for a non-object
    // value and is silently a no-op — the entry would vanish with zero
    // error even though the line is syntactically well-formed. Reproduced
    // and confirmed by Codex; textToValueMap now builds via
    // Object.fromEntries, which is immune to this.
    const result = textToValueMap("__proto__=special\nVIP=vip");
    expect(Object.prototype.hasOwnProperty.call(result, "__proto__")).toBe(
      true,
    );
    expect(result.__proto__).toBe("special");
    expect(result.VIP).toBe("vip");
    expect(Object.entries(result)).toEqual(
      expect.arrayContaining([
        ["__proto__", "special"],
        ["VIP", "vip"],
      ]),
    );
    // And the object's actual prototype was never touched.
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });
});
