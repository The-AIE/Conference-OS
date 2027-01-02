/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { statusCommitCases } from "../fixtures/status-commit";
import { afterEach, expect, it, vi } from "vitest"; import { resendConfigCases } from "../fixtures/resend-config"; const delivery = vi.hoisted(() => ({ send: vi.fn() })); vi.mock("resend", () => ({ Resend: class { emails = { send: delivery.send }; } })); vi.mock("@/lib/db", () => ({ prisma: {
  $queryRaw: vi.fn().mockResolvedValue([{ value: 1 }]),
  domainEvent: { findFirst: vi.fn().mockResolvedValue({ createdAt: new Date() }) },
} })); import { GET, HEAD } from "@/app/api/status/route"; import { isResendConfigured } from "@/lib/resend"; afterEach(() => vi.unstubAllEnvs()); it.each(resendConfigCases)("public status agrees with delivery for %s", async (_label, key, sender, expected) => {
  vi.stubEnv("VERCEL_ENV", "production"); vi.stubEnv("MAIL_CAPTURE_MODE", ""); vi.stubEnv("MAIL_CAPTURE_TO", "");
  for (const name of ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY", "STRIPE_SECRET_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "INNGEST_EVENT_KEY", "INNGEST_SIGNING_KEY"]) {
    vi.stubEnv(name, "test-value");
  } for (const name of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_MESSAGING_SERVICE_SID", "TWILIO_PHONE_NUMBER", "TWILIO_FROM_NUMBER", "VERCEL_GIT_COMMIT_SHA", "npm_package_version"]) {
    vi.stubEnv(name, undefined);
  } vi.stubEnv("RESEND_API_KEY", key); vi.stubEnv("RESEND_FROM_EMAIL", sender); expect(isResendConfigured()).toBe(expected); const response = await GET(); expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("no-store"); const report = await response.json(); expect(report.components.find((component: { id: string }) => component.id === "email")).toEqual({
    id: "email", name: "Email",
    status: expected ? "operational" : "not_configured",
    description: expected ? "Resend is configured for transactional email with a default sender." : "Resend default-sender email is not configured; explicit event/support senders require an API key and a valid sender.",
  }); expect(report.status).toBe(expected ? "operational" : "degraded"); expect(report.ok).toBe(true); expect(report.components.some((component: { id: string; status: string }) => component.id === "email" && component.status === "operational")).toBe(isResendConfigured()); const head = await HEAD(); expect(head.status).toBe(response.status); expect(head.headers.get("Cache-Control")).toBe("no-store"); expect(await head.text()).toBe(""); expect(delivery.send).not.toHaveBeenCalled();
});

it.each(statusCommitCases)("public status commit: $label", async ({ env, commitSha, version }) => {
  for (const name of ["VERCEL_GIT_COMMIT_SHA", "SOURCE_COMMIT", "npm_package_version"]) {
    vi.stubEnv(name, env[name]);
  }
  vi.stubEnv("VERCEL_GIT_COMMIT_REF", "private-branch");
  vi.stubEnv("VERCEL_PROJECT_NAME", "private-project");
  const response = await GET();
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const report = await response.json();
  expect(report).toMatchObject({ commitSha, version });
  expect(Object.keys(report).sort()).toEqual([
    "checkedAt", "commitSha", "components", "ok", "status", "version",
  ]);
  expect(JSON.stringify(report)).not.toMatch(/private-branch|private-project|SOURCE_COMMIT|VERCEL_GIT_COMMIT/);
  const head = await HEAD();
  expect(head.status).toBe(response.status);
  expect(await head.text()).toBe("");
});
