/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkBotId: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock("botid/server", () => ({
  checkBotId: mocks.checkBotId,
}));

vi.mock("@/lib/logger", () => ({
  logWarn: mocks.logWarn,
}));

import { assertNotBot } from "@/lib/bot-protection";

describe("assertNotBot (#951)", () => {
  beforeEach(() => {
    mocks.checkBotId.mockReset();
    mocks.logWarn.mockReset();
  });

  it("allows a request BotID classifies as human", async () => {
    mocks.checkBotId.mockResolvedValue({
      isHuman: true,
      isBot: false,
      isVerifiedBot: false,
      bypassed: false,
    });

    const result = await assertNotBot();

    expect(result).toEqual({ ok: true });
    expect(mocks.logWarn).not.toHaveBeenCalled();
  });

  it("blocks a request BotID classifies as a bot", async () => {
    mocks.checkBotId.mockResolvedValue({
      isHuman: false,
      isBot: true,
      isVerifiedBot: false,
      bypassed: false,
    });

    const result = await assertNotBot();

    expect(result).toEqual({
      ok: false,
      error: expect.stringContaining("automated"),
    });
    expect(result).not.toHaveProperty("reason");
  });

  it("relies solely on isBot, not isVerifiedBot — a bot BotID marks isBot:false (e.g. a verified crawler) passes, per this helper's own policy of trusting isBot alone", async () => {
    mocks.checkBotId.mockResolvedValue({
      isHuman: false,
      isBot: false,
      isVerifiedBot: true,
      bypassed: false,
    });

    const result = await assertNotBot();

    expect(result).toEqual({ ok: true });
  });

  it("does NOT special-case isVerifiedBot as an override — isBot:true still blocks even when isVerifiedBot:true", async () => {
    // Guards against a design ambiguity a cross-vendor review flagged: this
    // is a deliberate ConferenceOS product-policy choice (block on isBot
    // alone, no verified-bot allowlist), not a guarantee BotID's SDK itself
    // makes — Vercel's own docs describe isVerifiedBot as a separate signal
    // an application can choose to special-case. If a future issue wants to
    // let specific verified crawlers through (e.g. for SEO), that requires
    // adding an explicit isVerifiedBot check here — it does not already
    // exist implicitly.
    mocks.checkBotId.mockResolvedValue({
      isHuman: false,
      isBot: true,
      isVerifiedBot: true,
      bypassed: false,
    });

    const result = await assertNotBot();

    expect(result.ok).toBe(false);
  });

  it("fails OPEN (allows) when checkBotId throws — never the sole gate", async () => {
    mocks.checkBotId.mockRejectedValue(
      new Error("VERCEL_OIDC_TOKEN is not set")
    );

    const result = await assertNotBot();

    expect(result).toEqual({ ok: true });
    expect(mocks.logWarn).toHaveBeenCalledWith(
      "bot_protection_check_failed",
      expect.objectContaining({
        scope: "bot-protection",
        code: "BOT_PROTECTION_CHECK_FAILED",
        reason: "VERCEL_OIDC_TOKEN is not set",
      })
    );
  });

  it("fails OPEN when checkBotId rejects with a non-Error value", async () => {
    mocks.checkBotId.mockRejectedValue("network unreachable");

    const result = await assertNotBot();

    expect(result).toEqual({ ok: true });
    expect(mocks.logWarn).toHaveBeenCalledWith(
      "bot_protection_check_failed",
      expect.objectContaining({ reason: "network unreachable" })
    );
  });

  it("fails CLOSED when checkBotId throws and failClosedOnError is set (#2341)", async () => {
    mocks.checkBotId.mockRejectedValue(new Error("classifier down"));

    const result = await assertNotBot({ failClosedOnError: true });

    // A classifier outage is not a bot classification. Callers that fail
    // closed must be able to answer 503 instead of 403.
    expect(result).toEqual({
      ok: false,
      reason: "classifier_error",
      error: "We couldn't verify this request. Please try again in a moment.",
    });
    expect(mocks.logWarn).toHaveBeenCalledWith(
      "bot_protection_check_failed",
      expect.objectContaining({ failClosedOnError: true })
    );
  });

  it("labels a positive classification as reason bot when fail-closed (#2341)", async () => {
    mocks.checkBotId.mockResolvedValue({
      isHuman: false,
      isBot: true,
      isVerifiedBot: false,
      bypassed: false,
    });

    const result = await assertNotBot({ failClosedOnError: true });

    expect(result).toEqual({
      ok: false,
      reason: "bot",
      error: expect.stringContaining("automated"),
    });
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty object", {}],
    ["isBot null", { isBot: null }],
    ["isBot undefined", { isBot: undefined }],
    ["isBot string false", { isBot: "false" }],
    ["isBot string true", { isBot: "true" }],
    ["isBot zero", { isBot: 0 }],
    ["non-object", "false"],
  ])(
    "fail-closed treats a malformed classifier result (%s) as classifier_error (#2341)",
    async (_label, value) => {
      mocks.checkBotId.mockResolvedValue(value);

      const result = await assertNotBot({ failClosedOnError: true });

      expect(result).toEqual({
        ok: false,
        reason: "classifier_error",
        error: "We couldn't verify this request. Please try again in a moment.",
      });
    },
  );

  it("default callers are unchanged for a malformed classifier result (#2341)", async () => {
    // A truthy non-boolean is still a bot block, with no reason field.
    mocks.checkBotId.mockResolvedValue({ isBot: "false" });

    const truthy = await assertNotBot();

    expect(truthy).toEqual({
      ok: false,
      error: expect.stringContaining("automated"),
    });
    expect(truthy).not.toHaveProperty("reason");

    // A falsy non-boolean still fail-opens. Do not validate this path.
    mocks.logWarn.mockClear();
    mocks.checkBotId.mockResolvedValue({});
    const empty = await assertNotBot();

    expect(empty).toEqual({ ok: true });
    expect(mocks.logWarn).not.toHaveBeenCalled();
  });
});
