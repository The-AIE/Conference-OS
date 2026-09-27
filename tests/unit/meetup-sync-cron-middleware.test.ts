/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { isCronBearerRequest } from "../../src/middleware";

// Vercel Cron calls /api/meetup/sync with `Authorization: Bearer $CRON_SECRET`
// and no Clerk session. Middleware must let exactly that request reach the
// handler, and nothing wider.

const SNAPSHOT_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in SNAPSHOT_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SNAPSHOT_ENV);
}

// Low-entropy fixture so the secret scanner does not read it as key material.
const SECRET = "fixture".repeat(6);
const SYNC_URL = "http://localhost/api/meetup/sync";

function cronRequest(
  Ctor: typeof NextRequest,
  url = SYNC_URL,
  { method = "GET", authorization = `Bearer ${SECRET}` as string | null } = {},
) {
  const headers = new Headers();
  if (authorization !== null) headers.set("authorization", authorization);
  return new Ctor(new URL(url), { method, headers });
}

async function freshMiddleware() {
  vi.resetModules();
  const [{ default: middleware }, { NextRequest: FreshNextRequest }] =
    await Promise.all([import("../../src/middleware"), import("next/server")]);
  return { middleware, NextRequest: FreshNextRequest as typeof NextRequest };
}

describe("isCronBearerRequest", () => {
  afterEach(restoreEnv);

  it("accepts GET /api/meetup/sync with the matching bearer token", () => {
    process.env.CRON_SECRET = SECRET;
    expect(isCronBearerRequest(cronRequest(NextRequest))).toBe(true);
  });

  it("accepts GET /api/meetup/recordings-sync with the matching bearer token", () => {
    process.env.CRON_SECRET = SECRET;
    expect(
      isCronBearerRequest(
        cronRequest(NextRequest, "http://localhost/api/meetup/recordings-sync"),
      ),
    ).toBe(true);
    expect(
      isCronBearerRequest(
        cronRequest(NextRequest, "http://localhost/api/meetup/recordings-sync", {
          authorization: "Bearer wrong",
        }),
      ),
    ).toBe(false);
  });

  it("rejects missing, wrong, unprefixed, and near-miss tokens", () => {
    process.env.CRON_SECRET = SECRET;
    for (const authorization of [
      null,
      "",
      "Bearer ",
      "Bearer wrong",
      `Bearer ${SECRET.slice(0, -1)}`,
      `Bearer ${SECRET}x`,
      `Bearer ${SECRET.slice(0, -1)}X`,
      SECRET,
      `bearer ${SECRET}`,
    ]) {
      expect(
        isCronBearerRequest(cronRequest(NextRequest, SYNC_URL, { authorization })),
      ).toBe(false);
    }
  });

  it("rejects non-GET methods and every other path", () => {
    process.env.CRON_SECRET = SECRET;
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect(
        isCronBearerRequest(cronRequest(NextRequest, SYNC_URL, { method })),
      ).toBe(false);
    }
    for (const path of [
      "/api/meetup",
      "/api/meetup/member-sync",
      "/api/meetup/sync/extra",
      "/api/inngest",
      "/api/admin/reviews",
      "/organizer",
    ]) {
      expect(
        isCronBearerRequest(cronRequest(NextRequest, `http://localhost${path}`)),
      ).toBe(false);
    }
  });

  it("fails closed when CRON_SECRET is unset or empty", () => {
    delete process.env.CRON_SECRET;
    expect(isCronBearerRequest(cronRequest(NextRequest))).toBe(false);
    expect(
      isCronBearerRequest(
        cronRequest(NextRequest, SYNC_URL, { authorization: "Bearer " }),
      ),
    ).toBe(false);

    process.env.CRON_SECRET = "";
    expect(
      isCronBearerRequest(
        cronRequest(NextRequest, SYNC_URL, { authorization: "Bearer " }),
      ),
    ).toBe(false);
  });
});

describe("middleware passes the cron bearer call to /api/meetup/sync", () => {
  afterEach(restoreEnv);

  it("without Clerk: bearer GET continues; everything else stays gated", async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    process.env.CRON_SECRET = SECRET;
    const { middleware, NextRequest: Req } = await freshMiddleware();

    const ok = await middleware(cronRequest(Req));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("location")).toBeNull();
    expect(ok.headers.get("x-middleware-next")).toBe("1");

    for (const req of [
      cronRequest(Req, SYNC_URL, { authorization: null }),
      cronRequest(Req, SYNC_URL, { authorization: "Bearer wrong" }),
      cronRequest(Req, SYNC_URL, { method: "POST" }),
      cronRequest(Req, "http://localhost/api/meetup/member-sync"),
      cronRequest(Req, "http://localhost/api/inngest"),
    ]) {
      const res = await middleware(req);
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/setup-required");
    }
  });

  it("with Clerk: bearer GET continues; a sessionless request is redirected to sign-in", async () => {
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = `pk_test_${Buffer.from(
      "clerk.example.com$",
    ).toString("base64")}`;
    process.env.CRON_SECRET = SECRET;
    const { middleware, NextRequest: Req } = await freshMiddleware();

    const ok = await middleware(cronRequest(Req));
    // Clerk continues the request as a same-URL rewrite. The cron call has no
    // Clerk session, and its Authorization header is forwarded to the handler,
    // which re-verifies CRON_SECRET.
    expect(ok.status).toBe(200);
    expect(ok.headers.get("location")).toBeNull();
    expect(ok.headers.get("x-middleware-rewrite")).toBe(SYNC_URL);
    expect(ok.headers.get("x-clerk-auth-status")).toBe("signed-out");
    expect(ok.headers.get("x-middleware-request-authorization")).toBe(
      `Bearer ${SECRET}`,
    );

    for (const req of [
      cronRequest(Req, SYNC_URL, { authorization: null }),
      cronRequest(Req, SYNC_URL, { authorization: "Bearer wrong" }),
      cronRequest(Req, SYNC_URL, { method: "POST" }),
    ]) {
      const res = await middleware(req);
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/sign-in");
    }
  });
});

describe("vercel.json crons", () => {
  afterEach(restoreEnv);

  const vercelConfig = JSON.parse(
    readFileSync(join(process.cwd(), "vercel.json"), "utf8"),
  ) as { crons?: Array<{ path: string; schedule: string }> };

  it("schedules the daily Meetup sync", () => {
    expect(vercelConfig.crons).toContainEqual({
      path: "/api/meetup/sync",
      schedule: "0 13 * * *",
    });
  });

  it("schedules the daily Meetup recordings sync after the schedule sync", () => {
    expect(vercelConfig.crons).toContainEqual({
      path: "/api/meetup/recordings-sync",
      schedule: "15 13 * * *",
    });
  });

  it("every cron path is reachable through middleware with the cron bearer", () => {
    process.env.CRON_SECRET = SECRET;
    expect(vercelConfig.crons?.length ?? 0).toBeGreaterThan(0);
    for (const { path } of vercelConfig.crons ?? []) {
      expect(
        isCronBearerRequest(cronRequest(NextRequest, `http://localhost${path}`)),
      ).toBe(true);
    }
  });
});
