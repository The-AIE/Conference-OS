/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { publicServingOrigin } from "@/lib/custom-domain-core";
import { rewriteCustomDomainHost } from "@/lib/middleware/custom-domain";
import { nextWithCsp } from "@/lib/middleware/request-id";
import { imgSrcAllowsUrl } from "@/lib/security-headers";

vi.mock("@/lib/middleware/event-access", () => ({
  resolveEventAccessReference: async (_kind: string, host: string) =>
    host === "conference.example.org" ? "conference" : null,
  enforceEventAccess: async () => null,
}));

const warningKey = Symbol.for("conference-os.untrusted-forwarding-warning");
const warningState = globalThis as typeof globalThis & { [warningKey]?: boolean };
const warningMessage = "Forwarded host/protocol headers ignored: no trusted proxy configured. Custom-domain routing and HTTPS logo self matching may be unavailable. For an isolated trusted proxy chain, set TRUSTED_PROXY_HOPS to its exact positive hop count and overwrite/preserve a single public host and protocol.";

beforeEach(() => {
  delete warningState[warningKey];
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("TRUSTED_PROXY_HOPS", "0");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://install.example.org");
  vi.stubEnv("IMAGE_REMOTE_HOSTS", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  delete warningState[warningKey];
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function request(host = "localhost:3000", forwarding: Record<string, string> = {
  "x-forwarded-host": "conference.example.org", "x-forwarded-proto": "https",
}) {
  return new NextRequest("http://localhost:3000/cfp", { headers: {
    host, ...forwarding, "x-request-id": "private-request-marker",
    "x-csp-request-origin": "https://private-origin.example.org",
  } });
}

it.each(["localhost:3000", "conference.example.org"])("ignores spoofed forwarding at zero hops for routing and HTTPS self: %s", async host => {
  const req = request(host, { "x-forwarded-host": "spoof.example.org", "x-forwarded-proto": "https" });
  expect(publicServingOrigin(req)).toBe(`http://${host}`);
  const routed = await rewriteCustomDomainHost(req);
  if (host === "localhost:3000") expect(routed).toBeNull();
  else {
    expect(routed?.headers.get("x-event-custom-domain")).toBe(host);
    expect(routed?.headers.get("x-middleware-rewrite")).toBe("http://localhost:3000/events/conference/cfp");
  }
  const response = nextWithCsp(req);
  const origin = response.headers.get("x-middleware-request-x-csp-request-origin")!;
  expect(origin).toBe(`http://${host}`);
  expect(imgSrcAllowsUrl(new URL("https://conference.example.org/logo.png"), origin)).toBe(false);
  expect(imgSrcAllowsUrl(new URL("https://spoof.example.org/logo.png"), origin)).toBe(false);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("");
  expect([...response.headers.values()].join("\n")).not.toContain(warningMessage);
});

it.each([["", "1"], ["", "2"], ["1", "0"]])("uses explicitly trusted public host/protocol for routing and HTTPS self (Vercel=%s, hops=%s)", async (vercel, hops) => {
  vi.stubEnv("VERCEL", vercel);
  vi.stubEnv("TRUSTED_PROXY_HOPS", hops);
  const req = request();
  const routed = await rewriteCustomDomainHost(req);
  expect(routed?.headers.get("x-event-custom-domain")).toBe("conference.example.org");
  expect(routed?.headers.get("x-middleware-rewrite")).toBe("http://localhost:3000/events/conference/cfp");
  const origin = nextWithCsp(req).headers.get("x-middleware-request-x-csp-request-origin")!;
  expect(origin).toBe("https://conference.example.org");
  expect(routed?.headers.get("x-middleware-request-x-csp-request-origin")).toBe(origin);
  expect(imgSrcAllowsUrl(new URL(origin + "/logo.png"), origin)).toBe("self");
  expect(console.warn).not.toHaveBeenCalled();
});

it("keeps origin resolution available if the warning sink throws", () => {
  vi.mocked(console.warn).mockImplementation(() => { throw new Error("warning sink unavailable"); });
  expect(publicServingOrigin(request())).toBe("http://localhost:3000");
  expect(publicServingOrigin(request())).toBe("http://localhost:3000");
  expect(console.warn).toHaveBeenCalledTimes(1);
});

it.each([
  { "x-forwarded-host": "private-host.example.org" },
  { "x-forwarded-proto": "https" },
  { "x-forwarded-host": "", "x-forwarded-proto": "" },
] as Record<string, string>[])("warns once per process with fixed text and no request data: %j", async forwarding => {
  expect(publicServingOrigin(request("localhost:3000", {}))).toBe("http://localhost:3000");
  expect(console.warn).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) {
    expect(publicServingOrigin(request("localhost:3000", forwarding))).toBe("http://localhost:3000");
  }
  // Separate module instances in the same process must share the warning latch.
  vi.resetModules();
  const reloaded = await import("@/lib/custom-domain-core");
  expect(reloaded.publicServingOrigin(request())).toBe("http://localhost:3000");
  expect(console.warn).toHaveBeenCalledTimes(1);
  const calls = vi.mocked(console.warn).mock.calls;
  expect(calls[0]).toHaveLength(1);
  expect(JSON.parse(calls[0][0])).toEqual({
    level: "warn", message: warningMessage, time: expect.any(String),
    service: "conference-os", env: expect.any(String),
    code: "untrusted_forwarding_ignored", scope: "public-serving-origin",
  });
  for (const value of ["private-host.example.org", "private-request-marker", "private-origin.example.org", "localhost:3000", "conference.example.org"]) {
    expect(calls[0][0]).not.toContain(value);
  }
});
