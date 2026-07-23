/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSentryInitOptions,
  getSentryDsn,
  initSentry,
  isSentryConfigured,
  scrubSentryEvent,
  type SentryLike,
} from "@/lib/sentry/init";

const ENV_KEYS = [
  "SENTRY_DSN",
  "NEXT_PUBLIC_SENTRY_DSN",
  "SENTRY_TRACES_SAMPLE_RATE",
  "NEXT_PUBLIC_APP_ENV",
  "VERCEL_ENV",
  "NODE_ENV",
] as const;

const originalEnv = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]])
);

function clearSentryEnv(): void {
  for (const key of ENV_KEYS) {
    if (key === "NODE_ENV") continue;
    delete process.env[key];
  }
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) {
      delete process.env[key];
    } else if (key === "NODE_ENV") {
      // Next.js types NODE_ENV as readonly; assign through a cast.
      (process.env as { NODE_ENV?: string }).NODE_ENV = value;
    } else {
      process.env[key] = value;
    }
  }
  vi.restoreAllMocks();
});

describe("Sentry init helper (#589)", () => {
  it("is a no-op without SENTRY_DSN (does not call Sentry.init)", () => {
    clearSentryEnv();

    expect(getSentryDsn()).toBeUndefined();
    expect(isSentryConfigured()).toBe(false);
    expect(buildSentryInitOptions()).toBeNull();

    const init = vi.fn();
    const mock: SentryLike = { init };
    expect(initSentry(mock)).toBe(false);
    expect(init).not.toHaveBeenCalled();
  });

  it("initializes with SENTRY_DSN and conservative PII defaults", () => {
    clearSentryEnv();
    process.env.SENTRY_DSN = "https://public@o0.ingest.sentry.io/1";
    process.env.NEXT_PUBLIC_APP_ENV = "production";

    expect(isSentryConfigured()).toBe(true);

    const init = vi.fn();
    const mock: SentryLike = { init };
    expect(initSentry(mock)).toBe(true);
    expect(init).toHaveBeenCalledTimes(1);

    const options = init.mock.calls[0][0];
    expect(options.dsn).toBe("https://public@o0.ingest.sentry.io/1");
    expect(options.environment).toBe("production");
    expect(options.tracesSampleRate).toBe(0);
    expect(options.sendDefaultPii).toBe(false);
    expect(options.dataCollection).toEqual({
      userInfo: false,
      httpBodies: [],
      genAI: { inputs: false, outputs: false },
    });
    expect(typeof options.beforeSend).toBe("function");
  });

  it("falls back to NEXT_PUBLIC_SENTRY_DSN when SENTRY_DSN is unset", () => {
    clearSentryEnv();
    process.env.NEXT_PUBLIC_SENTRY_DSN =
      "https://public@o0.ingest.sentry.io/2";

    expect(getSentryDsn()).toBe("https://public@o0.ingest.sentry.io/2");
    expect(initSentry({ init: vi.fn() })).toBe(true);
  });

  it("honors SENTRY_TRACES_SAMPLE_RATE when valid", () => {
    clearSentryEnv();
    process.env.SENTRY_DSN = "https://public@o0.ingest.sentry.io/1";
    process.env.SENTRY_TRACES_SAMPLE_RATE = "0.05";

    const options = buildSentryInitOptions();
    expect(options?.tracesSampleRate).toBe(0.05);
  });

  it("scrubs user email and request bodies before send", () => {
    const scrubbed = scrubSentryEvent({
      user: {
        id: "user_123",
        email: "attendee@example.com",
        username: "attendee@example.com",
        ip_address: "203.0.113.10",
      },
      request: {
        data: { password: "secret", email: "x@y.com" },
        cookies: "session=abc",
        headers: { authorization: "Bearer tok", cookie: "a=b" },
        url: "/api/checkout",
      },
    });

    expect(scrubbed.user?.id).toBe("user_123");
    expect(scrubbed.user?.email).toBeUndefined();
    expect(scrubbed.user?.username).toBeUndefined();
    expect(scrubbed.user?.ip_address).toBeUndefined();
    expect(scrubbed.request?.data).toBeUndefined();
    expect(scrubbed.request?.cookies).toBeUndefined();
    expect(scrubbed.request?.headers).toBeUndefined();
    expect(scrubbed.request?.url).toBe("/api/checkout");
  });
});
