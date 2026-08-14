/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { NextRequest } from "next/server";
import {
  isNextControlFlowError,
  parseBody,
  parsePagination,
  parseQuery,
  parseValue,
  wrapProviderHandler,
} from "@/lib/api-validation";
import { requiredTrimmedString, shortText } from "@/lib/schemas";

function jsonRequest(body: unknown, path = "http://localhost/api/x") {
  return new NextRequest(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("parseBody", () => {
  const schema = z.object({ name: requiredTrimmedString });

  it("returns typed data on success", async () => {
    const parsed = await parseBody(schema, jsonRequest({ name: " Ada " }));
    expect(parsed instanceof Response).toBe(false);
    if (parsed instanceof Response) return;
    expect(parsed.name).toBe("Ada");
  });

  it("returns ERR_API_001 when a field fails", async () => {
    const parsed = await parseBody(schema, jsonRequest({ name: "  " }));
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(422);
    await expect(parsed.json()).resolves.toMatchObject({
      code: "ERR_API_001",
    });
  });

  it("returns ERR_API_003 for invalid JSON", async () => {
    const parsed = await parseBody(schema, jsonRequest("not-json"));
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(400);
    await expect(parsed.json()).resolves.toMatchObject({
      code: "ERR_API_003",
    });
  });

  it("uses the v1 envelope when requested", async () => {
    const parsed = await parseBody(schema, jsonRequest({}), { envelope: "v1" });
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(422);
    await expect(parsed.json()).resolves.toMatchObject({
      success: false,
      data: null,
      meta: { code: "ERR_API_001" },
    });
  });

  it("uses the check-in {success, message} envelope when requested", async () => {
    const parsed = await parseBody(schema, jsonRequest({}), {
      envelope: "legacy",
    });
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(422);
    await expect(parsed.json()).resolves.toEqual({
      success: false,
      message: expect.any(String),
    });
  });
});

describe("parseQuery", () => {
  it("parses search params", () => {
    const parsed = parseQuery(
      z.object({ code: shortText, ticketTypeId: shortText }),
      new Request("http://localhost/api/x?code=SAVE10&ticketTypeId=tt_1")
    );
    expect(parsed instanceof Response).toBe(false);
    if (parsed instanceof Response) return;
    expect(parsed).toEqual({ code: "SAVE10", ticketTypeId: "tt_1" });
  });

  it("returns ERR_API_001 when a required param is missing", () => {
    const parsed = parseQuery(
      z.object({ code: shortText }),
      new Request("http://localhost/api/x")
    );
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(422);
  });

  it("keeps the first value when a query param is duplicated", () => {
    const parsed = parseQuery(
      z.object({ code: shortText }),
      new Request("http://localhost/api/x?code=FIRST&code=LAST")
    );
    expect(parsed instanceof Response).toBe(false);
    if (parsed instanceof Response) return;
    expect(parsed.code).toBe("FIRST");
  });
});

describe("parsePagination", () => {
  it("defaults and clamps like paginationParams", () => {
    const parsed = parsePagination(new Request("http://localhost/api/x"));
    expect(parsed instanceof Response).toBe(false);
    if (parsed instanceof Response) return;
    expect(parsed).toEqual({
      page: 1,
      perPage: 50,
      skip: 0,
      sortBy: "createdAt",
      sortDir: "desc",
    });
  });

  it("rejects non-numeric page instead of defaulting", async () => {
    const parsed = parsePagination(
      new Request("http://localhost/api/x?page=abc&perPage=200&sortDir=asc")
    );
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(422);
    await expect(parsed.json()).resolves.toMatchObject({
      code: "ERR_API_001",
    });
  });

  it("rejects invalid sortDir instead of defaulting", async () => {
    const parsed = parsePagination(
      new Request("http://localhost/api/x?sortDir=sideways")
    );
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(422);
  });

  it("still clamps an oversized numeric perPage", () => {
    const parsed = parsePagination(
      new Request("http://localhost/api/x?page=1&perPage=200&sortDir=asc")
    );
    expect(parsed instanceof Response).toBe(false);
    if (parsed instanceof Response) return;
    expect(parsed.page).toBe(1);
    expect(parsed.perPage).toBe(100);
    expect(parsed.sortDir).toBe("asc");
  });

  it("rejects an oversized numeric page string with 422, not Infinity", async () => {
    const parsed = parsePagination(
      new Request(`http://localhost/api/x?page=${"9".repeat(20)}`)
    );
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(422);
    await expect(parsed.json()).resolves.toMatchObject({
      code: "ERR_API_001",
    });
  });

  it("rejects individually-safe page and perPage whose derived skip is unsafe", async () => {
    const parsed = parsePagination(
      new Request(
        `http://localhost/api/x?page=${Number.MAX_SAFE_INTEGER}&perPage=100`
      )
    );
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(422);
    await expect(parsed.json()).resolves.toMatchObject({
      code: "ERR_API_001",
    });
  });

  it("rejects a derived skip past the pagination ceiling", async () => {
    const parsed = parsePagination(
      new Request("http://localhost/api/x?page=10002&perPage=100")
    );
    expect(parsed).toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) return;
    expect(parsed.status).toBe(422);
  });
});

describe("parseValue / control-flow", () => {
  it("validates a path param", () => {
    const parsed = parseValue(shortText, "evt_1");
    expect(parsed).toBe("evt_1");
  });

  it("detects Next.js redirect errors", () => {
    const err = Object.assign(new Error("redirect"), {
      digest: "NEXT_REDIRECT;replace;/sign-in",
    });
    expect(isNextControlFlowError(err)).toBe(true);
    expect(isNextControlFlowError(new Error("nope"))).toBe(false);
  });
});

describe("wrapProviderHandler", () => {
  it("forwards a thrown provider Response and its headers", async () => {
    const thrown = new Response("signature rejected", {
      status: 401,
      headers: {
        "x-inngest-sdk": "js:inngest@3",
        "x-inngest-req-id": "req_planted",
      },
    });
    const res = await wrapProviderHandler(async () => {
      throw thrown;
    });
    expect(res).toBe(thrown);
    expect(res.status).toBe(401);
    expect(res.headers.get("x-inngest-sdk")).toBe("js:inngest@3");
    expect(res.headers.get("x-inngest-req-id")).toBe("req_planted");
    await expect(res.text()).resolves.toBe("signature rejected");
  });

  it("maps an unexpected throw to the registry JSON, not a provider body", async () => {
    const res = await wrapProviderHandler(async () => {
      throw new Error("boom");
    });
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({
      code: "ERR_API_004",
    });
  });
});
