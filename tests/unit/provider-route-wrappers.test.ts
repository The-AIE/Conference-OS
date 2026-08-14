/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("inngest/next", () => ({
  serve: () => ({
    GET: async () =>
      new Response(JSON.stringify({ message: "unauthorized" }), {
        status: 401,
        headers: {
          "x-inngest-sdk": "js:inngest@3",
          "x-inngest-req-id": "req_inngest_fail",
        },
      }),
    POST: async () => {
      throw new Response("bad signature", {
        status: 401,
        headers: { "x-inngest-sdk": "js:inngest@3" },
      });
    },
    PUT: async () => new Response("ok"),
  }),
}));

vi.mock("@/inngest/client", () => ({ inngest: {} }));
vi.mock("@/inngest/functions", () => ({ functions: [] }));

vi.mock("uploadthing/next", () => ({
  createRouteHandler: () => ({
    GET: async () => new Response("ok"),
    POST: async () =>
      new Response(JSON.stringify({ error: "Invalid signature" }), {
        status: 401,
        headers: { "x-uploadthing-version": "7.0.0" },
      }),
  }),
}));

vi.mock("@/app/api/uploadthing/core", () => ({ ourFileRouter: {} }));

import {
  GET as inngestGet,
  POST as inngestPost,
} from "@/app/api/inngest/route";
import { POST as uploadthingPost } from "@/app/api/uploadthing/route";

describe("Inngest route wrapper", () => {
  it("returns the provider signature-failure Response, not registry JSON", async () => {
    const res = await inngestGet(
      new NextRequest("http://localhost/api/inngest"),
      {}
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("x-inngest-sdk")).toBe("js:inngest@3");
    expect(res.headers.get("x-inngest-req-id")).toBe("req_inngest_fail");
    await expect(res.json()).resolves.toEqual({ message: "unauthorized" });
  });

  it("forwards a thrown Inngest Response instead of wrapping it as ERR_API_004", async () => {
    const res = await inngestPost(
      new NextRequest("http://localhost/api/inngest", { method: "POST" }),
      {}
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("x-inngest-sdk")).toBe("js:inngest@3");
    await expect(res.text()).resolves.toBe("bad signature");
  });
});

describe("UploadThing route wrapper", () => {
  it("returns the provider signature-failure Response, not registry JSON", async () => {
    const res = await uploadthingPost(
      new NextRequest("http://localhost/api/uploadthing", { method: "POST" })
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("x-uploadthing-version")).toBe("7.0.0");
    await expect(res.json()).resolves.toEqual({ error: "Invalid signature" });
  });
});
