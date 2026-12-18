/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({ prisma: { event: { findUnique: async () => ({ id: "event", slug: "event" }) }, session: { findUnique: async () => null } } }));
import { handleMcpRequest } from "@/lib/mcp-server";
import { BY_NAME } from "@/lib/mcp-tools/registry";
import { appError, errorResponse } from "@/lib/errors";
import { VenueValidationError } from "@/lib/services/venue-validation";
import { SessionSpeakerServiceError } from "@/lib/session-speaker-service";
import { SEVEN_WRITERS } from "../helpers/mcp-seven-writer-fixtures";
const call = (name: string, args: object = {}) => handleMcpRequest({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name, arguments: args } }, { keyId: "actor", role: "cos_admin", eventId: null, scopes: ["mcp"], principalType: "API_KEY" });
afterEach(() => vi.restoreAllMocks());
it.each([
  ["create_session", { eventId: "event", title: "Session" }, "startTime and endTime (ISO dates) are required"],
  ["create_session", { eventId: "event", title: "Session", startTime: "bad-date" }, "Invalid date value"],
  ["update_session", { eventId: "event", sessionId: "missing" }, "Session not found"],
  ["update_event_travel_content", { eventId: "event", transitInfo: "Bus", expectedUpdatedAt: 42 }, "expectedUpdatedAt must be an ISO timestamp or null."],
])("hides the untyped %s diagnostic behind the canonical public internal error (%j)", async (tool, args, diagnostic) => {
  const response = await call(tool as string, args as object);
  expect(response).toEqual({ jsonrpc: "2.0", id: 8, error: { code: -32000, message: "Internal server error" } });
  expect(JSON.stringify(response)).not.toContain(diagnostic);
});
it("records auditedErrors only on the seven writers and hides untyped text on every other tool", async () => {
  const opted = [...BY_NAME.values()].filter(tool => "auditedErrors" in tool && tool.auditedErrors).map(tool => tool.def.name);
  expect(opted.sort()).toEqual([...SEVEN_WRITERS].sort());
  for (const tool of BY_NAME.values()) {
    if ((SEVEN_WRITERS as readonly string[]).includes(tool.def.name)) continue;
    vi.spyOn(tool, "handler").mockRejectedValueOnce(new Error("VALIDATION: startDate must precede endDate"));
    const response = await handleMcpRequest({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: tool.def.name, arguments: tool.noEventTarget ? {} : { eventId: "event" } } }, { keyId: "actor", role: "cos_admin", eventId: null, scopes: ["mcp", ...(tool.requiredScopes ?? [])], principalType: "API_KEY" });
    expect(response.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(JSON.stringify(response)).not.toContain("VALIDATION: startDate must precede endDate");
  }
});
it.each(SEVEN_WRITERS)("%s honors canonical exposure and keeps internal context private", async name => {
  const handler = vi.spyOn(BY_NAME.get(name)!, "handler");
  for (const exposeMessage of [true, false]) {
    const error = appError("ERR_API_001", { message: exposeMessage ? "capacity must be positive" : "private-provider private-subject", exposeMessage, cause: new Error("private-provider"), context: { subject: "private-subject" } });
    handler.mockRejectedValueOnce(error);
    const response = await call(name, { eventId: "event" });
    const canonical = errorResponse(error.code, { message: error.toPublicJSON().error });
    expect(canonical.status).toBe(422);
    expect(await canonical.json()).toEqual({ code: "ERR_API_001", error: exposeMessage ? "capacity must be positive" : "Bad request" });
    expect(response).toEqual({ jsonrpc: "2.0", id: 8, error: { code: -32000, message: exposeMessage ? "capacity must be positive" : "Bad request", ...(["create_venue", "update_venue", "create_room", "update_room"].includes(name) ? {} : { data: { code: "ERR_API_001", status: 422 } }) } });
    expect(JSON.stringify(response)).not.toMatch(/private-|cause|context/);
  }
});
it.each([
  [{ name: "", capacity: 0 }, "VALIDATION: name, capacity: Invalid field"],
  [{ capacity: 0 }, "VALIDATION: capacity: Capacity must be a positive whole number when set"],
  [{ privateSubject: "private-provider" }, "VALIDATION: Invalid field"],
])("normalizes only structured venue fields (%j)", async (patch, message) => {
  expect((await call("create_room", { venueId: "venue", name: "Room", roomType: "BREAKOUT", ...patch })).error).toEqual({ code: -32000, message });
});
it("classification survives internal diagnostic rewording in typed speaker and venue errors", async () => {
  for (const detail of ["old internal diagnostic", "reworded private-provider private-subject"]) {
    const speaker = vi.spyOn(BY_NAME.get("create_speaker")!, "handler").mockRejectedValueOnce(new SessionSpeakerServiceError("not_found", detail));
    expect((await call("create_speaker", { eventId: "event" })).error).toEqual({ code: -32000, message: "not_found: Session speaker resource not found.", data: { code: "not_found", status: 404 } });
    speaker.mockRestore();
    // Exercise structured venue errors through the transport boundary.
    const venue = new VenueValidationError(["capacity"], "capacity", detail);
    expect(venue.reason).toBe("capacity");
    const handler = vi.spyOn(BY_NAME.get("update_room")!, "handler").mockRejectedValueOnce(venue);
    expect((await call("update_room")).error).toEqual({ code: -32000, message: "VALIDATION: capacity: Capacity must be a positive whole number when set" });
    handler.mockRestore();
  }
});
