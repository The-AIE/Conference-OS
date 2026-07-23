/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PUBLIC_APP_ORIGIN,
  publicAppUrl,
  resolvePublicAppOrigin,
} from "@/lib/public-app-url";

describe("resolvePublicAppOrigin", () => {
  it("prefers NEXT_PUBLIC_APP_URL when valid", () => {
    expect(
      resolvePublicAppOrigin({
        NEXT_PUBLIC_APP_URL: "https://app.example.com",
        VERCEL_PROJECT_PRODUCTION_URL: "other.vercel.app",
      })
    ).toBe("https://app.example.com");
  });

  it("falls back to Vercel production host, never conference-os.com", () => {
    expect(
      resolvePublicAppOrigin({
        VERCEL_PROJECT_PRODUCTION_URL: "conference-os-vercel.vercel.app",
      })
    ).toBe("https://conference-os-vercel.vercel.app");

    const origin = resolvePublicAppOrigin({ NODE_ENV: "production" });
    expect(origin).toBe(DEFAULT_PUBLIC_APP_ORIGIN);
    expect(origin).not.toContain("conference-os.com");
  });

  it("uses localhost in development when nothing else is set", () => {
    expect(resolvePublicAppOrigin({ NODE_ENV: "development" })).toBe(
      "http://localhost:3000"
    );
  });

  it("builds absolute public URLs", () => {
    const env = { NEXT_PUBLIC_APP_URL: "https://app.example.com" };
    expect(publicAppUrl("/", env)).toBe("https://app.example.com");
    expect(publicAppUrl("/events/ai-space-jam", env)).toBe(
      "https://app.example.com/events/ai-space-jam"
    );
  });
});
