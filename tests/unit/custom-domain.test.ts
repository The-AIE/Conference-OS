/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  eventPublicOrigin,
  isPlatformHost,
  mapCustomDomainPath,
  normalizeCustomDomain,
  normalizeHostHeader,
  customDomainChallengeHostname,
  CUSTOM_DOMAIN_TXT_VALUE_PREFIX,
} from "@/lib/custom-domain-core";
import {
  buildCustomDomainVerificationToken,
  customDomainTxtRecordValue,
} from "@/lib/custom-domain";

describe("normalizeCustomDomain", () => {
  it("strips scheme, path, port, and lowercases", () => {
    expect(normalizeCustomDomain("https://Conference.Example.COM:443/path")).toBe(
      "conference.example.com",
    );
  });

  it("returns null for empty, localhost, and IPs", () => {
    expect(normalizeCustomDomain("")).toBeNull();
    expect(normalizeCustomDomain("localhost")).toBeNull();
    expect(normalizeCustomDomain("127.0.0.1")).toBeNull();
    expect(normalizeCustomDomain("not a domain")).toBeNull();
  });

  it("accepts valid apex and subdomain hosts", () => {
    expect(normalizeCustomDomain("allthingsai.org")).toBe("allthingsai.org");
    expect(normalizeCustomDomain("2027.allthingsai.org")).toBe(
      "2027.allthingsai.org",
    );
  });
});

describe("normalizeHostHeader / isPlatformHost", () => {
  it("strips port from host header", () => {
    expect(normalizeHostHeader("Example.com:443")).toBe("example.com");
    expect(normalizeHostHeader("a.b.com, proxy")).toBe("a.b.com");
  });

  it("treats vercel and localhost as platform hosts", () => {
    expect(isPlatformHost("localhost:3000")).toBe(true);
    expect(isPlatformHost("conference-os-vercel.vercel.app")).toBe(true);
    expect(
      isPlatformHost("custom.example.com", {
        NODE_ENV: "test",
        NEXT_PUBLIC_APP_URL: "https://conference-os-vercel.vercel.app",
      } as NodeJS.ProcessEnv),
    ).toBe(false);
  });
});

describe("verification token", () => {
  it("is stable for the same event+domain+secret", () => {
    const env = {
      NODE_ENV: "test",
      CUSTOM_DOMAIN_VERIFY_SECRET: "test-secret",
    } as NodeJS.ProcessEnv;
    const a = buildCustomDomainVerificationToken("evt_1", "conf.example.com", env);
    const b = buildCustomDomainVerificationToken("evt_1", "conf.example.com", env);
    expect(a).toBe(b);
    expect(a.length).toBe(32);
    expect(customDomainTxtRecordValue("evt_1", "conf.example.com", env)).toBe(
      `${CUSTOM_DOMAIN_TXT_VALUE_PREFIX}${a}`,
    );
    expect(customDomainChallengeHostname("conf.example.com")).toBe(
      "_conferenceos-challenge.conf.example.com",
    );
  });

  it("changes when domain or event changes", () => {
    const env = {
      NODE_ENV: "test",
      CUSTOM_DOMAIN_VERIFY_SECRET: "test-secret",
    } as NodeJS.ProcessEnv;
    const a = buildCustomDomainVerificationToken("evt_1", "a.example.com", env);
    const b = buildCustomDomainVerificationToken("evt_2", "a.example.com", env);
    const c = buildCustomDomainVerificationToken("evt_1", "b.example.com", env);
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it("throws in production auth env when no signing secrets are set (#852)", () => {
    expect(() =>
      buildCustomDomainVerificationToken(
        "evt_1",
        "conf.example.com",
        { VERCEL_ENV: "production" } as unknown as NodeJS.ProcessEnv,
      ),
    ).toThrow(/CUSTOM_DOMAIN_VERIFY_SECRET/);
  });
});

describe("mapCustomDomainPath", () => {
  it("maps root and nested paths under the event slug", () => {
    expect(mapCustomDomainPath("/", "my-event")).toBe("/events/my-event");
    expect(mapCustomDomainPath("/schedule", "my-event")).toBe(
      "/events/my-event/schedule",
    );
    expect(mapCustomDomainPath("/events/my-event/speakers", "my-event")).toBe(
      "/events/my-event/speakers",
    );
  });
});

describe("eventPublicOrigin", () => {
  it("uses https custom domain when set", () => {
    expect(eventPublicOrigin("conf.example.com")).toBe(
      "https://conf.example.com",
    );
  });
});
