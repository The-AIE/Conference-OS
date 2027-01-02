/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  aggregateOverallStatus,
  classifyHeartbeat,
  collectSystemStatus,
  HEARTBEAT_DEGRADED_MS,
  HEARTBEAT_OK_MS,
  httpStatusForReport,
  isClerkConfigured,
  isInngestConfigured,
  isResendEnvConfigured,
  isStripeConfigured,
  isTwilioEnvConfigured,
  resolveDeploymentSnapshot,
  resolveStatusVersion,
  type StatusComponent,
  type StatusEnv,
} from "@/lib/status";

import { isResendConfigured } from "@/lib/resend";
import { resendConfigCases } from "../fixtures/resend-config";
import { statusCommitCases, vercelCommit } from "../fixtures/status-commit";

afterEach(() => vi.unstubAllEnvs());

const fullyConfiguredEnv: StatusEnv = {
  DATABASE_URL: "postgres://local/test",
  VERCEL_ENV: "production",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_x",
  CLERK_SECRET_KEY: "sk_test_x",
  STRIPE_SECRET_KEY: "sk_test_x",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_x",
  RESEND_API_KEY: "re_test",
  RESEND_FROM_EMAIL: "support@example-mail.org",
  TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "token",
  TWILIO_PHONE_NUMBER: "+15555550100",
  INNGEST_EVENT_KEY: "event_key",
  INNGEST_SIGNING_KEY: "sign_key",
  VERCEL_GIT_COMMIT_SHA: vercelCommit,
};

function component(
  partial: Pick<StatusComponent, "id" | "status"> &
    Partial<StatusComponent>
): StatusComponent {
  return {
    name: partial.id,
    description: partial.description ?? partial.status,
    ...partial,
  };
}

describe("config helpers", () => {
  it.each(resendConfigCases)("agrees with delivery for %s", (_label, key, sender, expected) => {
    // Opposite ambient configuration must not override the explicit status bag.
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("MAIL_CAPTURE_MODE", "");
    vi.stubEnv("MAIL_CAPTURE_TO", "");
    vi.stubEnv("RESEND_API_KEY", expected ? undefined : "test-key");
    vi.stubEnv("RESEND_FROM_EMAIL", expected ? undefined : "a@example-mail.org");
    const configured = isResendEnvConfigured({ VERCEL_ENV: "production", RESEND_API_KEY: key, RESEND_FROM_EMAIL: sender });
    expect(configured).toBe(expected);
    vi.stubEnv("RESEND_API_KEY", key);
    vi.stubEnv("RESEND_FROM_EMAIL", sender);
    expect(isResendConfigured()).toBe(expected);
    expect(configured).toBe(isResendConfigured());
  });

  it("detects Clerk / Stripe / Resend / Twilio / Inngest configuration", () => {
    expect(isClerkConfigured(fullyConfiguredEnv)).toBe(true);
    expect(isStripeConfigured(fullyConfiguredEnv)).toBe(true);
    expect(isResendEnvConfigured(fullyConfiguredEnv)).toBe(true);
    expect(isTwilioEnvConfigured(fullyConfiguredEnv)).toBe(true);
    expect(isInngestConfigured(fullyConfiguredEnv)).toBe(true);

    expect(isClerkConfigured({})).toBe(false);
    expect(isStripeConfigured({ STRIPE_SECRET_KEY: "sk_test" })).toBe(false);
    expect(isResendEnvConfigured({})).toBe(false);
    expect(
      isTwilioEnvConfigured({
        TWILIO_ACCOUNT_SID: "AC",
        TWILIO_AUTH_TOKEN: "t",
      })
    ).toBe(false);
    expect(isInngestConfigured({ INNGEST_EVENT_KEY: "only" })).toBe(false);
  });

  it("prefers short git SHA for version", () => {
    expect(resolveStatusVersion(fullyConfiguredEnv)).toBe("abcdef0");
    expect(resolveStatusVersion({ npm_package_version: "1.2.3" })).toBe("1.2.3");
    expect(resolveStatusVersion({})).toBeNull();
  });
});

describe("resolveDeploymentSnapshot (#1125)", () => {
  it("prefers short SHA version and surfaces full SHA, env, and ref", () => {
    const env: StatusEnv = {
      VERCEL_GIT_COMMIT_SHA: vercelCommit,
      VERCEL_ENV: "production",
      VERCEL_GIT_COMMIT_REF: "release",
      npm_package_version: "0.1.19",
    };
    expect(resolveDeploymentSnapshot(env)).toEqual({
      version: "abcdef0",
      commitSha: vercelCommit,
      environment: "production",
      gitRef: "release",
    });
  });

  it("falls back to package version and labels missing Vercel env as local", () => {
    expect(
      resolveDeploymentSnapshot({ npm_package_version: "1.2.3" })
    ).toEqual({
      version: "1.2.3",
      commitSha: null,
      environment: "local",
      gitRef: null,
    });
  });

  it("returns null version when nothing is set", () => {
    expect(resolveDeploymentSnapshot({})).toEqual({
      version: null,
      commitSha: null,
      environment: "local",
      gitRef: null,
    });
  });
});

describe("shared status commit identity (#612)", () => {
  it.each(statusCommitCases)("resolves $label consistently", async ({ env, commitSha, version }) => {
    expect(resolveStatusVersion(env)).toBe(version);
    expect(resolveDeploymentSnapshot(env)).toEqual({
      version, commitSha, environment: "local", gitRef: null,
    });
    const report = await collectSystemStatus({
      env,
      pingDatabase: async () => {},
      loadLatestHeartbeat: async () => null,
    });
    expect(report).toMatchObject({ version, commitSha });
  });
});

describe("classifyHeartbeat", () => {
  const now = new Date("2026-07-23T12:00:00.000Z");

  it("marks a fresh heartbeat operational", () => {
    const last = new Date(now.getTime() - HEARTBEAT_OK_MS + 60_000);
    const result = classifyHeartbeat(last, now);
    expect(result.status).toBe("operational");
    expect(result.lastHeartbeatAt).toBe(last.toISOString());
  });

  it("marks a moderately stale heartbeat degraded", () => {
    const last = new Date(now.getTime() - HEARTBEAT_OK_MS - 60_000);
    expect(classifyHeartbeat(last, now).status).toBe("degraded");
  });

  it("marks a very stale or missing heartbeat degraded (not outage)", () => {
    const last = new Date(now.getTime() - HEARTBEAT_DEGRADED_MS - 1);
    expect(classifyHeartbeat(last, now).status).toBe("degraded");
    expect(classifyHeartbeat(null, now).status).toBe("degraded");
    expect(classifyHeartbeat(null, now).lastHeartbeatAt).toBeNull();
  });
});

describe("aggregateOverallStatus", () => {
  it("returns outage when the database is down", () => {
    expect(
      aggregateOverallStatus([
        component({ id: "app", status: "operational" }),
        component({ id: "database", status: "outage" }),
      ])
    ).toBe("outage");
  });

  it("returns degraded for required missing config or stale jobs", () => {
    expect(
      aggregateOverallStatus([
        component({ id: "app", status: "operational" }),
        component({ id: "database", status: "operational" }),
        component({ id: "auth", status: "not_configured" }),
      ])
    ).toBe("degraded");

    expect(
      aggregateOverallStatus([
        component({ id: "app", status: "operational" }),
        component({ id: "database", status: "operational" }),
        component({ id: "jobs", status: "degraded" }),
        component({ id: "auth", status: "operational" }),
        component({ id: "payments", status: "operational" }),
        component({ id: "email", status: "operational" }),
      ])
    ).toBe("degraded");
  });

  it("ignores optional SMS not_configured for overall status", () => {
    expect(
      aggregateOverallStatus([
        component({ id: "app", status: "operational" }),
        component({ id: "database", status: "operational" }),
        component({ id: "jobs", status: "operational" }),
        component({ id: "auth", status: "operational" }),
        component({ id: "payments", status: "operational" }),
        component({ id: "email", status: "operational" }),
        component({ id: "sms", status: "not_configured" }),
      ])
    ).toBe("operational");
  });
});

describe("collectSystemStatus", () => {
  const now = new Date("2026-07-23T12:00:00.000Z");

  it("reports operational when DB, heartbeat, and required services are good", async () => {
    const report = await collectSystemStatus({
      now: () => now,
      env: fullyConfiguredEnv,
      pingDatabase: async () => undefined,
      loadLatestHeartbeat: async () => ({
        createdAt: new Date(now.getTime() - 5 * 60 * 1000),
      }),
    });

    expect(report.ok).toBe(true);
    expect(report.status).toBe("operational");
    expect(report.version).toBe("abcdef0");
    expect(report.components.map((c) => c.id)).toEqual([
      "app",
      "database",
      "jobs",
      "auth",
      "payments",
      "email",
      "sms",
    ]);
    expect(httpStatusForReport(report)).toBe(200);

    const db = report.components.find((c) => c.id === "database");
    expect(db?.status).toBe("operational");
    expect(typeof db?.latencyMs).toBe("number");

    const jobs = report.components.find((c) => c.id === "jobs");
    expect(jobs?.status).toBe("operational");
    expect(jobs?.lastHeartbeatAt).toBe(
      new Date(now.getTime() - 5 * 60 * 1000).toISOString()
    );
  });

  it("returns outage + HTTP 503 when the database ping fails", async () => {
    const report = await collectSystemStatus({
      now: () => now,
      env: fullyConfiguredEnv,
      pingDatabase: async () => {
        throw new Error("connection refused");
      },
      loadLatestHeartbeat: async () => {
        throw new Error("should not be called");
      },
    });

    expect(report.ok).toBe(false);
    expect(report.status).toBe("outage");
    expect(httpStatusForReport(report)).toBe(503);
    expect(report.components.find((c) => c.id === "database")?.status).toBe(
      "outage"
    );
    expect(report.components.find((c) => c.id === "jobs")?.status).toBe(
      "degraded"
    );
  });

  it("marks jobs not_configured when Inngest env is missing and no heartbeat", async () => {
    const env: StatusEnv = {
      ...fullyConfiguredEnv,
      INNGEST_EVENT_KEY: undefined,
      INNGEST_SIGNING_KEY: undefined,
    };
    const report = await collectSystemStatus({
      now: () => now,
      env,
      pingDatabase: async () => undefined,
      loadLatestHeartbeat: async () => null,
    });

    const jobs = report.components.find((c) => c.id === "jobs");
    expect(jobs?.status).toBe("not_configured");
    // jobs not_configured alone does not force degraded overall (Inngest optional)
    expect(report.status).toBe("operational");
  });

  it("marks required services not_configured when env is empty", async () => {
    const report = await collectSystemStatus({
      now: () => now,
      env: {},
      pingDatabase: async () => undefined,
      loadLatestHeartbeat: async () => ({
        createdAt: new Date(now.getTime() - 1_000),
      }),
    });

    expect(report.status).toBe("degraded");
    expect(report.components.find((c) => c.id === "auth")?.status).toBe(
      "not_configured"
    );
    expect(report.components.find((c) => c.id === "payments")?.status).toBe(
      "not_configured"
    );
    expect(report.components.find((c) => c.id === "email")?.status).toBe(
      "not_configured"
    );
    expect(report.components.find((c) => c.id === "sms")?.status).toBe(
      "not_configured"
    );
  });
});
