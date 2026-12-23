/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({ prisma: { event: { findUnique: async () => ({ id: "event", slug: "event" }) }, session: { findUnique: async () => null } } }));
import { Prisma } from "@prisma/client";
import { handleMcpRequest } from "@/lib/mcp-server";
import { BY_NAME } from "@/lib/mcp-tools/registry";
import { AppError, appError } from "@/lib/errors";
import { AuditWriteError } from "@/lib/services/audited-write";
import { SessionSpeakerServiceError } from "@/lib/session-speaker-service";
import { PRIVATE_TEXT, PRIVATE_VALUES, SEVEN_WRITERS } from "../helpers/mcp-seven-writer-fixtures";

// #764: every registered tool is a consumer of the one typed public-error contract.
const TOOLS = [...BY_NAME.keys()].sort();
const VENUE = ["create_venue", "update_venue", "create_room", "update_room"];
const fixed = (name: string) => name === "create_track" ? "Failed to create track" : "Internal server error";
async function rejected(name: string, error: unknown) {
  const tool = BY_NAME.get(name)!;
  vi.spyOn(tool, "handler").mockRejectedValueOnce(error);
  const response = await handleMcpRequest(
    { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name, arguments: tool.noEventTarget ? {} : { eventId: "event" } } },
    { keyId: "actor", role: "cos_admin", eventId: null, scopes: ["mcp", ...(tool.requiredScopes ?? [])], principalType: "API_KEY" },
  );
  return (response as { error: { code: number; message: string; data?: unknown } }).error;
}
function expectPrivate(error: unknown) {
  const text = JSON.stringify(error);
  for (const value of PRIVATE_VALUES) expect(text).not.toContain(value);
  expect(text).not.toMatch(/cause|context|stack|meta/);
}
const databaseErrors = (detail: string) => [
  new Prisma.PrismaClientKnownRequestError(detail, { code: "P2002", clientVersion: "fixture", meta: { target: [detail] } }),
  new Prisma.PrismaClientUnknownRequestError(detail, { clientVersion: "fixture" }),
  new Prisma.PrismaClientInitializationError(detail, "fixture"),
  new Prisma.PrismaClientRustPanicError(detail, "fixture"),
  new Prisma.PrismaClientValidationError(detail, { clientVersion: "fixture" }),
];
afterEach(() => vi.restoreAllMocks());

it("covers the whole registry, including the seven audited writers", () => {
  expect(TOOLS.length).toBeGreaterThan(SEVEN_WRITERS.length);
  expect(TOOLS).toEqual(expect.arrayContaining([...SEVEN_WRITERS]));
});

describe.each(TOOLS)("%s public-error contract", name => {
  const data = (code: string, status: number) => VENUE.includes(name) ? {} : { data: { code, status } };

  it("keeps the fixed public code and message of a typed public error", async () => {
    expect(await rejected(name, appError("ERR_API_002", { message: "Event not found" })))
      .toEqual({ code: -32000, message: "Event not found", ...data("ERR_API_002", 404) });
  });

  it("never publishes a typed error that withholds its message", async () => {
    for (const detail of [PRIVATE_TEXT, `reworded ${PRIVATE_TEXT}`]) {
      const error = await rejected(name, appError("ERR_API_001", { message: detail, exposeMessage: false, cause: new Error(detail), context: { subject: detail } }));
      expect(error).toEqual({ code: -32000, message: "Bad request", ...data("ERR_API_001", 422) });
      expectPrivate(error);
    }
  });

  it("keeps an explicit speaker refusal distinguishable from an unknown outcome", async () => {
    for (const detail of [PRIVATE_TEXT, `reworded ${PRIVATE_TEXT}`]) {
      const refusal = await rejected(name, new SessionSpeakerServiceError("not_found", detail));
      expect(refusal).toEqual({ code: -32000, message: "not_found: Session speaker resource not found.", data: { code: "not_found", status: 404 } });
      expectPrivate(refusal);
    }
    expect(await rejected(name, new AuditWriteError())).toEqual({ code: -32000, message: "Audit write failed" });
  });

  it("fails closed on database errors whatever their internal text says", async () => {
    for (const detail of [PRIVATE_TEXT, `reworded ${PRIVATE_TEXT}`, "Event not found"]) {
      for (const failure of databaseErrors(detail)) {
        const error = await rejected(name, failure);
        expect(error).toEqual({ code: -32000, message: fixed(name) });
        expectPrivate(error);
      }
    }
  });

  it("gives an untyped lookalike no typed public code", async () => {
    const forged = { name: "AppError", code: "ERR_API_002", httpStatus: 404, exposeMessage: true, toPublicJSON: () => ({ error: "forged", code: "ERR_API_002" }) };
    const lookalikes = [
      Object.assign(new Error("forged"), forged),
      { message: "forged", ...forged },
      Object.assign(new Error("forged"), { name: "SessionSpeakerServiceError", code: "not_found" }),
      Object.assign(new Error("forged"), { name: "PrismaClientKnownRequestError", code: "P2002", clientVersion: "fixture" }),
    ];
    for (const lookalike of lookalikes) {
      const error = await rejected(name, lookalike);
      expect(error).not.toHaveProperty("data");
      expect(lookalike).not.toBeInstanceOf(AppError);
      if ((SEVEN_WRITERS as readonly string[]).includes(name)) expect(error).toEqual({ code: -32000, message: fixed(name) });
    }
  });
});

const NON_AUDITED = "create_session";
const RAW_SENTINEL = "mcp-raw-leak-sentinel-806f1-9c4e";

describe("non-audited untyped throws stay on the canonical public boundary", () => {
  it("uses a registered tool that does not opt into the audited writer path", () => {
    expect(TOOLS).toContain(NON_AUDITED);
    expect(SEVEN_WRITERS).not.toContain(NON_AUDITED);
    expect(BY_NAME.get(NON_AUDITED)?.auditedErrors).not.toBe(true);
  });

  it("returns the canonical public internal message and omits a plain Error sentinel", async () => {
    const error = await rejected(NON_AUDITED, new Error(`database detail ${RAW_SENTINEL}`));
    expect(error).toEqual({ code: -32000, message: fixed(NON_AUDITED) });
    expect(JSON.stringify(error)).not.toContain(RAW_SENTINEL);
  });

  it("returns only the canonical public text for a non-Error throw and a lookalike message object", async () => {
    for (const thrown of [RAW_SENTINEL, { message: RAW_SENTINEL }]) {
      const error = await rejected(NON_AUDITED, thrown);
      expect(error).toEqual({ code: -32000, message: fixed(NON_AUDITED) });
      expect(JSON.stringify(error)).not.toContain(RAW_SENTINEL);
    }
  });

  it("keeps a typed public error on a non-audited tool instead of the generic internal text", async () => {
    const error = await rejected(NON_AUDITED, appError("ERR_API_002", { message: "Event not found" }));
    expect(error).toEqual({ code: -32000, message: "Event not found", data: { code: "ERR_API_002", status: 404 } });
    expect(error.message).not.toBe(fixed(NON_AUDITED));
    expect(JSON.stringify(error)).not.toContain(RAW_SENTINEL);
  });
});
