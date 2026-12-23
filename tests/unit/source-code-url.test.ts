/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_SOURCE_CODE_URL, sourceCodeUrl } from "@/lib/legal/notices";

describe("AGPL section 13 source link", () => {
  it("defaults to this repository and trims a non-default override", () => {
    const previous = process.env.NEXT_PUBLIC_SOURCE_CODE_URL;
    try {
      delete process.env.NEXT_PUBLIC_SOURCE_CODE_URL;
      expect(DEFAULT_SOURCE_CODE_URL).toBe("https://github.com/The-AIE/Conference-OS");
      expect(sourceCodeUrl()).toBe("https://github.com/The-AIE/Conference-OS");

      process.env.NEXT_PUBLIC_SOURCE_CODE_URL = "  https://example.org/fork  ";
      expect(sourceCodeUrl()).toBe("https://example.org/fork");
    } finally {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_SOURCE_CODE_URL;
      else process.env.NEXT_PUBLIC_SOURCE_CODE_URL = previous;
    }
  });
});
