/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { isInngestServeRequest } from "../../src/middleware";

// Inngest calls /api/inngest with no Clerk session (#1990). Middleware lets
// exactly that path through only when the SDK will verify signatures: a signing
// key is configured and the client is not in dev mode. serve() then rejects
// every unsigned request, including out-of-band sync (enableUnauthedSync: false).

const prismaMock = vi.hoisted(() => ({
  domainEvent: { create: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: prismaMock }));

const SNAPSHOT_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in SNAPSHOT_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SNAPSHOT_ENV);
}

// Low-entropy fixtures so the secret scanner does not read them as key material.
const SIGNING_KEY = "signkey".repeat(6);
const HANDLER_SIGNING_KEY = "signkey-test-" + "ab".repeat(32);

const BASE_URL = "http://localhost/api/inngest";
const EXEC_URL = `${BASE_URL}?fnId=conference-os-app-health-heartbeat&stepId=step`;
const METHODS = ["GET", "POST", "PUT"] as const;
const SERVE_URLS = [BASE_URL, EXEC_URL];

function makeRequest(Ctor: typeof NextRequest, url: string, method = "GET") {
  return new Ctor(new URL(url), { method });
}

// Pass null to unset the key. An explicit `undefined` would take the default.
function configureInngest(signingKey: string | null = SIGNING_KEY) {
  if (signingKey === null) delete process.env.INNGEST_SIGNING_KEY;
  else process.env.INNGEST_SIGNING_KEY = signingKey;
  delete process.env.INNGEST_DEV;
}

function withoutClerk() {
  delete process.env.CLERK_SECRET_KEY;
  delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
}

function withClerk() {
  process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = `pk_test_${Buffer.from(
    "clerk.example.com$",
  ).toString("base64")}`;
}

async function freshMiddleware() {
  vi.resetModules();
  const [{ default: middleware }, { NextRequest: FreshNextRequest }] =
    await Promise.all([import("../../src/middleware"), import("next/server")]);
  return { middleware, NextRequest: FreshNextRequest as typeof NextRequest };
}

describe("isInngestServeRequest", () => {
  afterEach(restoreEnv);

  it("accepts GET, POST, and PUT to exactly /api/inngest, with or without a query", () => {
    configureInngest();
    for (const url of SERVE_URLS) {
      for (const method of METHODS) {
        expect(isInngestServeRequest(makeRequest(NextRequest, url, method))).toBe(
          true,
        );
      }
    }
  });

  it("rejects every other pathname", () => {
    configureInngest();
    for (const path of [
      "/api/inngest/",
      "/api/inngest/x",
      "/api/inngestx",
      "/api/inngest.json",
      "/API/inngest",
      "/api/admin",
      "/api/meetup/sync",
    ]) {
      expect(
        isInngestServeRequest(makeRequest(NextRequest, `http://localhost${path}`)),
      ).toBe(false);
    }
  });

  it("fails closed when the signing key is unset, empty, or blank", () => {
    for (const signingKey of [null, "", "   "]) {
      configureInngest(signingKey);
      expect(isInngestServeRequest(makeRequest(NextRequest, BASE_URL))).toBe(false);
    }
  });

  it("fails closed when INNGEST_DEV is set to anything, even with a signing key", () => {
    configureInngest();
    for (const dev of ["1", "true", "0", "false", "http://localhost:8288"]) {
      process.env.INNGEST_DEV = dev;
      expect(isInngestServeRequest(makeRequest(NextRequest, BASE_URL))).toBe(false);
    }
    process.env.INNGEST_DEV = "";
    expect(isInngestServeRequest(makeRequest(NextRequest, BASE_URL))).toBe(true);
  });

  it("reads configuration at request time, not at module load", () => {
    const request = () => makeRequest(NextRequest, BASE_URL);
    configureInngest(null);
    expect(isInngestServeRequest(request())).toBe(false);
    process.env.INNGEST_SIGNING_KEY = SIGNING_KEY;
    expect(isInngestServeRequest(request())).toBe(true);
    process.env.INNGEST_DEV = "1";
    expect(isInngestServeRequest(request())).toBe(false);
    delete process.env.INNGEST_DEV;
    delete process.env.INNGEST_SIGNING_KEY;
    expect(isInngestServeRequest(request())).toBe(false);
  });
});

describe("middleware passes Inngest calls to /api/inngest", () => {
  afterEach(restoreEnv);

  it("without Clerk: continues when configured; stays gated otherwise", async () => {
    withoutClerk();
    const { middleware, NextRequest: Req } = await freshMiddleware();

    configureInngest();
    for (const url of SERVE_URLS) {
      for (const method of METHODS) {
        const res = await middleware(makeRequest(Req, url, method));
        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
        expect(res.headers.get("x-middleware-next")).toBe("1");
      }
    }

    const child = await middleware(
      makeRequest(Req, "http://localhost/api/inngest/x", "POST"),
    );
    expect(child.status).toBe(307);
    expect(child.headers.get("location")).toContain("/setup-required");

    process.env.INNGEST_DEV = "1";
    const devMode = await middleware(makeRequest(Req, EXEC_URL, "POST"));
    expect(devMode.status).toBe(307);
    expect(devMode.headers.get("location")).toContain("/setup-required");

    configureInngest(null);
    for (const method of METHODS) {
      const res = await middleware(makeRequest(Req, BASE_URL, method));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/setup-required");
    }
  });

  it("with Clerk: continues through Clerk when configured; redirects to sign-in otherwise", async () => {
    withClerk();
    const { middleware, NextRequest: Req } = await freshMiddleware();

    configureInngest();
    for (const url of SERVE_URLS) {
      for (const method of METHODS) {
        const res = await middleware(makeRequest(Req, url, method));
        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
        expect(res.headers.get("x-middleware-rewrite")).toBe(url);
        expect(res.headers.get("x-clerk-auth-status")).toBe("signed-out");
      }
    }

    const child = await middleware(
      makeRequest(Req, "http://localhost/api/inngest/x", "POST"),
    );
    expect(child.status).toBe(307);
    expect(child.headers.get("location")).toContain("/sign-in");

    configureInngest(null);
    for (const method of METHODS) {
      const res = await middleware(makeRequest(Req, BASE_URL, method));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/sign-in");
    }
  });
});

describe("real /api/inngest handler rejects unsigned requests", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    configureInngest(HANDLER_SIGNING_KEY);
    prismaMock.domainEvent.create.mockReset();
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("network disabled in this test"));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    restoreEnv();
  });

  async function freshRoute() {
    vi.resetModules();
    return import("../../src/app/api/inngest/route");
  }

  async function expectUnauthorized(res: Response) {
    expect(res.status).toBe(401);
    // The provider-route-wrappers test mocks serve() with this request id;
    // seeing it here would mean the real SDK never ran.
    expect(res.headers.get("x-inngest-req-id")).not.toBe("req_inngest_fail");
    await expect(res.json()).resolves.toEqual({ message: "Unauthorized" });
  }

  it("unsigned POST execution is rejected and runs nothing", async () => {
    const { POST } = await freshRoute();
    const res = await POST(
      new NextRequest(new URL(EXEC_URL), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          event: { name: "inngest/scheduled.timer", data: {} },
          events: [{ name: "inngest/scheduled.timer", data: {} }],
          steps: {},
          ctx: { run_id: "run_test", attempt: 0, stack: { stack: [], current: 0 } },
        }),
      }),
      undefined,
    );
    await expectUnauthorized(res);
    expect(prismaMock.domainEvent.create).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("unsigned GET introspection is rejected", async () => {
    const { GET } = await freshRoute();
    const res = await GET(new NextRequest(new URL(BASE_URL)), undefined);
    await expectUnauthorized(res);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("unsigned out-of-band PUT sync is rejected before any registration call", async () => {
    const { PUT } = await freshRoute();
    const res = await PUT(
      new NextRequest(new URL(BASE_URL), { method: "PUT" }),
      undefined,
    );
    await expectUnauthorized(res);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
