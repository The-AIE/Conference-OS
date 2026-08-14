/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppError,
  ERROR_CODES,
  appError,
  errorResponse,
  errorResponseFromUnknown,
  formatErrorForUser,
  isAppError,
  isErrorCode,
  listErrorCodes,
  mapDatabaseError,
  toAppError,
} from "@/lib/errors";
import {
  createLogger,
  logError,
  logInfo,
} from "@/lib/logger";
import {
  captureClientError,
  parseApiErrorBody,
  toastMessageFromUnknown,
} from "@/lib/client-errors";

describe("error code registry", () => {
  it("exposes unique stable codes for every major area", () => {
    const all = listErrorCodes();
    expect(all.length).toBeGreaterThanOrEqual(20);

    const codes = all.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);

    const areas = new Set(all.map((e) => e.area));
    for (const required of [
      "auth",
      "registration",
      "payment",
      "sms",
      "email",
      "integration",
      "job",
      "api",
      "database",
      "client",
    ] as const) {
      expect(areas.has(required)).toBe(true);
    }
  });

  it("validates known codes and rejects unknown ones", () => {
    expect(isErrorCode("ERR_AUTH_001")).toBe(true);
    expect(isErrorCode("ERR_NOT_REAL")).toBe(false);
    expect(ERROR_CODES.ERR_AUTH_001.httpStatus).toBe(401);
  });
});

describe("AppError", () => {
  it("builds from the registry with overridable message and context", () => {
    const err = appError("ERR_SMS_003", {
      message: "Twilio rejected the message (400)",
      context: { status: 400 },
    });
    expect(err).toBeInstanceOf(AppError);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe("ERR_SMS_003");
    expect(err.httpStatus).toBe(502);
    expect(err.area).toBe("sms");
    expect(err.message).toContain("Twilio");
    expect(err.context).toEqual({ status: 400 });
    expect(isAppError(err)).toBe(true);
  });

  it("serializes a public body with code + human message", () => {
    const err = appError("ERR_AUTH_001");
    expect(err.toPublicJSON("req-abc")).toEqual({
      error: "Authentication required",
      code: "ERR_AUTH_001",
      requestId: "req-abc",
    });
  });

  it("coerces unknown throws via toAppError", () => {
    const fromError = toAppError(new Error("boom"));
    expect(fromError.code).toBe("ERR_API_004");
    expect(fromError.message).toBe("boom");

    const fromString = toAppError("nope", "ERR_API_001");
    expect(fromString.code).toBe("ERR_API_001");
    expect(fromString.message).toBe("nope");

    const passthrough = toAppError(appError("ERR_PAY_002"));
    expect(passthrough.code).toBe("ERR_PAY_002");
  });
});

describe("mapDatabaseError", () => {
  it("maps Prisma connection failures to ERR_DB_001", () => {
    const err = Object.assign(new Error("Can't reach database server"), {
      code: "P1001",
    });
    const mapped = mapDatabaseError(err);
    expect(mapped?.code).toBe("ERR_DB_001");
    expect(mapped?.httpStatus).toBe(503);
  });

  it("maps missing records to ERR_DB_003", () => {
    const err = Object.assign(new Error("Record to update does not exist"), {
      code: "P2025",
    });
    expect(mapDatabaseError(err)?.code).toBe("ERR_DB_003");
  });

  it("returns null for non-database errors", () => {
    expect(mapDatabaseError(new Error("unrelated"))).toBeNull();
  });
});

describe("errorResponse helpers", () => {
  it("returns JSON with code, error message, and registry status", async () => {
    const res = errorResponse("ERR_AUTH_002", { requestId: "r1" });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body).toEqual({
      error: "You do not have permission to perform this action",
      code: "ERR_AUTH_002",
      requestId: "r1",
    });
  });

  it("maps unknown errors without leaking internals by default", async () => {
    const res = errorResponseFromUnknown(
      new Error("secret connection string postgresql://…"),
      "ERR_API_004"
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("ERR_API_004");
    expect(body.error).toBe(ERROR_CODES.ERR_API_004.message);
    expect(body.error).not.toContain("postgresql");
  });

  it("preserves AppError message and status", async () => {
    const res = errorResponseFromUnknown(
      appError("ERR_API_003", { message: "Invalid JSON body" })
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({
      code: "ERR_API_003",
      error: "Invalid JSON body",
    });
  });
});

describe("formatErrorForUser", () => {
  it("appends the code for support-friendly toasts", () => {
    expect(formatErrorForUser("ERR_CLI_001")).toBe(
      "Something went wrong in the browser (ERR_CLI_001)"
    );
  });
});

describe("logger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes structured JSON with scope and code", () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    logInfo("hello", { scope: "test", code: "ERR_API_001", foo: 1 });
    expect(spy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(String(spy.mock.calls[0][0]));
    expect(entry).toMatchObject({
      level: "info",
      message: "hello",
      service: "conference-os",
      scope: "test",
      code: "ERR_API_001",
      context: { foo: 1 },
    });
    expect(typeof entry.time).toBe("string");
  });

  it("logError tags AppError codes and createLogger scopes", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = createLogger("twilio");
    log.error("SMS failed", appError("ERR_SMS_003", { context: { status: 500 } }));
    expect(spy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(String(spy.mock.calls[0][0]));
    expect(entry.scope).toBe("twilio");
    expect(entry.code).toBe("ERR_SMS_003");
    expect(entry.err?.code).toBe("ERR_SMS_003");
    expect(entry.context).toMatchObject({ status: 500 });

    logError("raw", new Error("network"));
    const entry2 = JSON.parse(String(spy.mock.calls[1][0]));
    expect(entry2.code).toBe("ERR_API_004");
    expect(entry2.err?.message).toBe("network");
    expect(typeof entry2.err?.stack).toBe("string");
    expect(entry2.err?.stack).toContain("Error: network");
  });

  it("includes Error stacks in production and serializes non-Error throws", () => {
    const previous = process.env.NODE_ENV;
    (process.env as { NODE_ENV?: string }).NODE_ENV = "production";
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      logError("prod", new Error("x"));
      const entry = JSON.parse(String(spy.mock.calls[0][0]));
      expect(entry.err?.message).toBe("x");
      expect(typeof entry.err?.stack).toBe("string");
      expect(entry.err.stack).toContain("Error: x");

      const circular: { self?: unknown } = {};
      circular.self = circular;
      logError("object", { foo: 1, bar: "two" });
      const objEntry = JSON.parse(String(spy.mock.calls[1][0]));
      expect(objEntry.err?.message).toBe('{"foo":1,"bar":"two"}');

      logError("circular", circular);
      const circEntry = JSON.parse(String(spy.mock.calls[2][0]));
      expect(circEntry.err?.message).toBe('{"self":"[Circular]"}');
    } finally {
      (process.env as { NODE_ENV?: string }).NODE_ENV = previous;
    }
  });
});

describe("client-errors", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("captureClientError emits structured console output", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    captureClientError({
      code: "ERR_CLI_001",
      message: "boom",
      source: "test",
      context: { path: "/x" },
    });
    const entry = JSON.parse(String(spy.mock.calls[0][0]));
    expect(entry).toMatchObject({
      level: "error",
      code: "ERR_CLI_001",
      message: "boom",
      source: "test",
      scope: "client",
      context: { path: "/x" },
    });
  });

  it("parses API error bodies and formats toast text", () => {
    expect(
      parseApiErrorBody({ error: "Nope", code: "ERR_AUTH_002", requestId: "r" })
    ).toEqual({ error: "Nope", code: "ERR_AUTH_002", requestId: "r" });
    expect(parseApiErrorBody({ ok: true })).toBeNull();

    expect(
      toastMessageFromUnknown({ error: "Denied", code: "ERR_AUTH_002" })
    ).toBe("Denied (ERR_AUTH_002)");
    expect(toastMessageFromUnknown(new Error("fetch failed"))).toContain(
      "ERR_CLI_002"
    );
  });
});
