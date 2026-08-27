/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { redactEmail, redactPhone } from "@/lib/logger";

describe("redactEmail", () => {
  it("keeps the first local character and the domain", () => {
    expect(redactEmail("jane.doe@example.com")).toBe("j***@example.com");
    expect(redactEmail("Ada@Example.COM")).toBe("A***@Example.COM");
  });

  it("returns [invalid] for empty or malformed input", () => {
    expect(redactEmail("")).toBe("[invalid]");
    expect(redactEmail("   ")).toBe("[invalid]");
    expect(redactEmail("not-an-email")).toBe("[invalid]");
    expect(redactEmail("@example.com")).toBe("[invalid]");
    expect(redactEmail("user@")).toBe("[invalid]");
    expect(redactEmail("user@ example.com")).toBe("[invalid]");
  });

  it("does not throw on already-redacted, short, or non-string input", () => {
    expect(redactEmail("j***@example.com")).toBe("j***@example.com");
    expect(redactEmail("a@b.c")).toBe("a***@b.c");
    expect(redactEmail(undefined as unknown as string)).toBe("[invalid]");
    expect(redactEmail(null as unknown as string)).toBe("[invalid]");
    expect(() => redactEmail("")).not.toThrow();
    expect(() => redactEmail("j***@example.com")).not.toThrow();
  });

  it("does not leave a reconstructable original address", () => {
    const original = "ada.lovelace+tag@example.com";
    const redacted = redactEmail(original);
    expect(redacted).toBe("a***@example.com");
    expect(redacted).not.toContain(original);
    expect(redacted.toLowerCase()).not.toBe(original.toLowerCase());
    expect(redacted.replace(/\*/g, "")).not.toBe(original);
    expect(redacted).not.toContain("ada.lovelace");
    expect(redacted).not.toContain("+tag");
  });
});

describe("redactPhone", () => {
  it("keeps only the last four digits", () => {
    expect(redactPhone("+19195551234")).toBe("***-***-1234");
    expect(redactPhone("(919) 555-1234")).toBe("***-***-1234");
  });

  it("returns [invalid] for empty or digitless input", () => {
    expect(redactPhone("")).toBe("[invalid]");
    expect(redactPhone("   ")).toBe("[invalid]");
    expect(redactPhone("abc-def")).toBe("[invalid]");
  });

  it("does not throw on already-redacted, short, or non-string input", () => {
    expect(redactPhone("***-***-1234")).toBe("***-***-1234");
    expect(redactPhone("12")).toBe("***-***-12");
    expect(redactPhone("1234")).toBe("***-***-1234");
    expect(redactPhone(undefined as unknown as string)).toBe("[invalid]");
    expect(redactPhone(null as unknown as string)).toBe("[invalid]");
    expect(() => redactPhone("")).not.toThrow();
    expect(() => redactPhone("***-***-1234")).not.toThrow();
  });

  it("does not leave a reconstructable original number", () => {
    const original = "+19195550123";
    const redacted = redactPhone(original);
    expect(redacted).toBe("***-***-0123");
    expect(redacted).not.toContain(original);
    expect(redacted.replace(/\D/g, "")).not.toBe(original.replace(/\D/g, ""));
    expect(redacted).not.toContain("919555");
  });
});
