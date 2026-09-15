/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { resolveInngestAppId } from "../../src/inngest/client";

function env(value?: string): Record<string, string | undefined> {
  if (value === undefined) return {};
  return { INNGEST_APP_ID: value };
}

describe("resolveInngestAppId (#2004)", () => {
  it('pins the live conference-os-ata default as the literal "conference-os"', () => {
    expect(resolveInngestAppId(env())).toBe("conference-os");
  });

  it('returns "conference-os" when INNGEST_APP_ID is unset, empty, or whitespace', () => {
    expect(resolveInngestAppId(env())).toBe("conference-os");
    expect(resolveInngestAppId(env(""))).toBe("conference-os");
    expect(resolveInngestAppId(env("   "))).toBe("conference-os");
    expect(resolveInngestAppId(env("\t\n"))).toBe("conference-os");
  });

  it("returns a valid value trimmed", () => {
    expect(resolveInngestAppId(env("conference-os-vercel"))).toBe(
      "conference-os-vercel"
    );
    expect(resolveInngestAppId(env("  conference-os-vercel  "))).toBe(
      "conference-os-vercel"
    );
  });

  it("normalises values with characters outside [a-z0-9-] instead of collapsing onto the live ATA id", () => {
    expect(resolveInngestAppId(env("Conference-OS-Vercel"))).toBe(
      "conference-os-vercel"
    );
    expect(resolveInngestAppId(env("conference os vercel"))).toBe(
      "conference-os-vercel"
    );
    expect(resolveInngestAppId(env("  Conf__Vercel!! "))).toBe("conf-vercel");
    expect(resolveInngestAppId(env("!!!"))).toBe("conference-os");
  });
});
