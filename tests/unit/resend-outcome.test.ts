/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ fetch: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/resend-rate-limit", () => ({ waitForResendSendSlot: async () => undefined }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: state.log }) }));
import { sendEmail } from "@/lib/resend";

beforeEach(() => {
  state.fetch.mockReset(); state.log.mockReset();
  vi.stubGlobal("fetch", state.fetch);
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("MAIL_CAPTURE_MODE", "");
  vi.stubEnv("MAIL_CAPTURE_TO", "");
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.stubEnv("RESEND_FROM_EMAIL", "Conference OS <support@example-mail.org>");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const input = { to: "fixture@example.invalid", subject: "private subject", html: "private body", idempotencyKey: "decision-test" };

it.each([400, 401, 403, 404, 422, 429])("classifies an explicit HTTP %s refusal through the real SDK", async statusCode => {
  state.fetch.mockResolvedValue(new Response(JSON.stringify({ statusCode, name: "validation_error", message: "private provider detail" }), { status: statusCode }));
  expect(await sendEmail(input)).toEqual({ success: false, error: "Email delivery failed", code: "ERR_EMAIL_002", outcome: "refused" });
  expect(JSON.stringify(state.log.mock.calls)).not.toMatch(/private|fixture/);
});

it.each([408, 409, 500, 502, 503])("treats ambiguous HTTP %s as unknown through the real SDK", async statusCode => {
  state.fetch.mockResolvedValue(new Response(JSON.stringify({ statusCode, name: "application_error", message: "private provider detail" }), { status: statusCode }));
  expect(await sendEmail(input)).toEqual({ success: false, error: "Email delivery failed", code: "ERR_EMAIL_002", outcome: "unknown" });
  expect(JSON.stringify(state.log.mock.calls)).not.toMatch(/private|fixture/);
});

it.each(["transport", "malformed success", "unclassified error"])("preserves an unknown %s result through the real SDK", async kind => {
  if (kind === "transport") state.fetch.mockRejectedValue(new Error("private transport detail"));
  else state.fetch.mockResolvedValue(new Response(JSON.stringify(kind === "malformed success" ? {} : { message: "private provider detail" }), { status: kind === "malformed success" ? 200 : 400 }));
  expect(await sendEmail(input)).toEqual({ success: false, error: "Email delivery failed", code: "ERR_EMAIL_002", outcome: "unknown" });
  expect(JSON.stringify(state.log.mock.calls)).not.toMatch(/private|fixture/);
});
