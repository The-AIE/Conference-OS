/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { assignNextPublicAppUrl } from "../../scripts/build-app-url.mjs";
import { isPlatformHost } from "@/lib/custom-domain-core";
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
    expect(origin).not.toBe("https://app.example.invalid");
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

/**
 * Issue #87 diagnosis. Every case sets or deletes all five inputs that
 * resolvePublicAppOrigin reads, so no ambient process state reaches a result.
 */
const PUBLIC_HOST = "events.example.org";
const ALIAS_HOST = "project-abc123.platform-alias.example";
const DEPLOYMENT_HOST = "project-abc123-9f8e7d.platform-alias.example";
const UNSET = undefined;

type FiveInputs = {
  NEXT_PUBLIC_APP_URL: string | undefined;
  VERCEL_PROJECT_PRODUCTION_URL: string | undefined;
  VERCEL_URL: string | undefined;
  VERCEL_ENV: string | undefined;
  NODE_ENV: string | undefined;
};

/** Set each input, or delete it when its value is undefined. */
function stubFiveInputs(inputs: FiveInputs) {
  for (const [key, value] of Object.entries(inputs)) {
    vi.stubEnv(key, value);
  }
}

describe("public origin from the five environment inputs (#87)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Control: precedence over well-formed values. The matrix passes on
  // b88d3a41, so wrong precedence is not the mechanism.
  it.each<[string, FiveInputs, string]>([
    [
      "configured origin wins over both platform hosts in production",
      {
        NEXT_PUBLIC_APP_URL: `https://${PUBLIC_HOST}`,
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "production",
        NODE_ENV: "production",
      },
      `https://${PUBLIC_HOST}`,
    ],
    [
      "configured origin wins over both platform hosts on a preview",
      {
        NEXT_PUBLIC_APP_URL: `https://${PUBLIC_HOST}`,
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "preview",
        NODE_ENV: "production",
      },
      `https://${PUBLIC_HOST}`,
    ],
    [
      "a trailing slash on the configured origin is accepted",
      {
        NEXT_PUBLIC_APP_URL: `https://${PUBLIC_HOST}/`,
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "production",
        NODE_ENV: "production",
      },
      `https://${PUBLIC_HOST}`,
    ],
    [
      "no configured origin: the production host is the fallback in production",
      {
        NEXT_PUBLIC_APP_URL: UNSET,
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "production",
        NODE_ENV: "production",
      },
      `https://${ALIAS_HOST}`,
    ],
    [
      "no configured origin: a preview uses the production host, not its own",
      {
        NEXT_PUBLIC_APP_URL: UNSET,
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "preview",
        NODE_ENV: "production",
      },
      `https://${ALIAS_HOST}`,
    ],
    [
      "a blank configured origin counts as unset",
      {
        NEXT_PUBLIC_APP_URL: "   ",
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "production",
        NODE_ENV: "production",
      },
      `https://${ALIAS_HOST}`,
    ],
    [
      "the per-deployment host is used only in production with nothing else",
      {
        NEXT_PUBLIC_APP_URL: UNSET,
        VERCEL_PROJECT_PRODUCTION_URL: UNSET,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "production",
        NODE_ENV: "production",
      },
      `https://${DEPLOYMENT_HOST}`,
    ],
    [
      "a preview never selects its per-deployment host",
      {
        NEXT_PUBLIC_APP_URL: UNSET,
        VERCEL_PROJECT_PRODUCTION_URL: UNSET,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "preview",
        NODE_ENV: "production",
      },
      DEFAULT_PUBLIC_APP_ORIGIN,
    ],
    [
      "nothing set in development",
      {
        NEXT_PUBLIC_APP_URL: UNSET,
        VERCEL_PROJECT_PRODUCTION_URL: UNSET,
        VERCEL_URL: UNSET,
        VERCEL_ENV: UNSET,
        NODE_ENV: "development",
      },
      "http://localhost:3000",
    ],
    [
      "nothing set in production",
      {
        NEXT_PUBLIC_APP_URL: UNSET,
        VERCEL_PROJECT_PRODUCTION_URL: UNSET,
        VERCEL_URL: UNSET,
        VERCEL_ENV: UNSET,
        NODE_ENV: "production",
      },
      DEFAULT_PUBLIC_APP_ORIGIN,
    ],
  ])("control: %s", (_label, inputs, expected) => {
    stubFiveInputs(inputs);
    expect(resolvePublicAppOrigin()).toBe(expected);
  });

  // Control: the inputs are read on each call, not captured when the module
  // loads, so a value frozen at import is not the mechanism.
  it("control: reads the inputs on every call", () => {
    stubFiveInputs({
      NEXT_PUBLIC_APP_URL: `https://${PUBLIC_HOST}`,
      VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
      VERCEL_URL: DEPLOYMENT_HOST,
      VERCEL_ENV: "production",
      NODE_ENV: "production",
    });
    expect(resolvePublicAppOrigin()).toBe(`https://${PUBLIC_HOST}`);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", UNSET);
    expect(resolvePublicAppOrigin()).toBe(`https://${ALIAS_HOST}`);
  });

  // Control: with no configured origin the public host is not a platform
  // host, so an event without customDomain is not served there at all.
  it("control: an unconfigured public host is not a platform host", () => {
    stubFiveInputs({
      NEXT_PUBLIC_APP_URL: UNSET,
      VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
      VERCEL_URL: DEPLOYMENT_HOST,
      VERCEL_ENV: "production",
      NODE_ENV: "production",
    });
    expect(isPlatformHost(PUBLIC_HOST)).toBe(false);
    expect(isPlatformHost(ALIAS_HOST)).toBe(true);
  });

  // Reproduction. EXPECTED TO FAIL on b88d3a41. Host routing accepts these
  // NEXT_PUBLIC_APP_URL values and serves the site on the public host; origin
  // resolution discards the same values and falls through to the alias.
  describe.each<[string, string]>([
    ["a path after the host", `https://${PUBLIC_HOST}/events/ai-space-jam`],
    ["no scheme", PUBLIC_HOST],
  ])("configured origin with %s", (_label, configured) => {
    const inputs: FiveInputs = {
      NEXT_PUBLIC_APP_URL: configured,
      VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
      VERCEL_URL: DEPLOYMENT_HOST,
      VERCEL_ENV: "production",
      NODE_ENV: "production",
    };

    it("mechanism: host routing treats the public host as the platform host", () => {
      stubFiveInputs(inputs);
      expect(isPlatformHost(PUBLIC_HOST)).toBe(true);
    });

    it.fails("reproduction: the resolved origin is the public host, not the alias", () => {
      stubFiveInputs(inputs);
      expect(resolvePublicAppOrigin()).toBe(`https://${PUBLIC_HOST}`);
    });

    it.fails("reproduction: the event URL is on the public host, not the alias", () => {
      stubFiveInputs(inputs);
      expect(publicAppUrl("/events/ai-space-jam")).toBe(
        `https://${PUBLIC_HOST}/events/ai-space-jam`
      );
    });
  });
});
