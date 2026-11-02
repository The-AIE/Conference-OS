/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { assignNextPublicAppUrl } from "../../scripts/build-app-url.mjs";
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

  it("resolves a preview to the production host after the build assignment", () => {
    // The build assigns NEXT_PUBLIC_APP_URL from VERCEL_PROJECT_PRODUCTION_URL
    // on preview. VERCEL_URL is not the assigned origin.
    const env = {
      VERCEL_ENV: "preview",
      VERCEL_PROJECT_PRODUCTION_URL: "conference-os.vercel.app",
      VERCEL_URL: "feat-2445.vercel.app",
    };
    const assigned = assignNextPublicAppUrl(env, () => {});
    expect(assigned.assigned).toBe(true);
    expect(assigned.source).toBe("VERCEL_PROJECT_PRODUCTION_URL");
    const origin = resolvePublicAppOrigin(env);
    expect(origin).toBe("https://conference-os.vercel.app");
    expect(origin).not.toBe("https://demo.conferenceos.io");
    expect(origin).not.toBe(DEFAULT_PUBLIC_APP_ORIGIN);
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
