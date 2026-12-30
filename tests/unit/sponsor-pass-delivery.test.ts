/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deliverSponsorPass } from "@/lib/services/sponsor-pass-delivery";

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/resend", () => ({ sendEmail: send }));

const origin = "https://preview.example.test";
const path = "/events/example/sponsor-claim/" + "x".repeat(43);
const email = "recipient@example.test";
const beforeProviderSend = vi.fn(async () => true);

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("VERCEL_URL", "preview.example.test");
  send.mockReset().mockResolvedValue({ success: true, data: { id: "synthetic" } });
});
afterEach(() => { vi.unstubAllEnvs(); });

it("uses only the intended mailbox and passes through the final check", async () => {
  expect(await deliverSponsorPass({ email, path, beforeProviderSend })).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  const message = send.mock.calls[0][0];
  expect(message).toEqual({
    to: email, subject: "Your complimentary event pass",
    html: expect.stringContaining('href="' + origin + path + '"'),
    text: expect.stringContaining(origin + path), beforeProviderSend,
  });
});

it.each(["", "http://preview.example.test", "https://another.example.test", "https://preview.example.test/extra"])(
  "refuses an absent, unsafe or different preview origin %s", async url => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", url);
    expect(await deliverSponsorPass({ email, path, beforeProviderSend })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  },
);

it.each(["//another.example.test", path.slice(0, -1), path + "\n", path + "?redirect=elsewhere"])(
  "refuses altered server paths", async changed => {
    expect(await deliverSponsorPass({ email, path: changed, beforeProviderSend })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  },
);

it.each([{ success: false, skipped: true }, { success: false, outcome: "unknown" }, { success: true, data: {} }, { success: true }])(
  "requires a positive receipt with a provider id", async result => {
    send.mockResolvedValue(result);
    expect(await deliverSponsorPass({ email, path, beforeProviderSend })).toBe(false);
  },
);
