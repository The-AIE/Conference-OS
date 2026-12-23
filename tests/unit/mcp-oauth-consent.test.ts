// @vitest-environment jsdom
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userId: "user_admin", sessionId: "session_original" as string | null | undefined,
  metadata: { mcpAdmin: true } as Record<string, unknown>,
  client: vi.fn(), createCode: vi.fn(), findCode: vi.fn(), useCode: vi.fn(),
  createKey: vi.fn(), audit: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: {
  mcpOAuthClient: { findUnique: mocks.client },
  mcpOAuthAuthorizationCode: { create: mocks.createCode, findUnique: mocks.findCode, updateMany: mocks.useCode },
  apiKey: { create: mocks.createKey }, auditLog: { create: mocks.audit },
  organization: { findFirst: async () => null },
} }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<{ isClerkConfigured: boolean }>(), isClerkConfigured: true }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: mocks.userId, sessionId: mocks.sessionId }),
  currentUser: async () => ({ id: mocks.userId, publicMetadata: mocks.metadata }),
}));
import * as authorize from "@/app/api/oauth/authorize/route";
import { POST as token } from "@/app/api/oauth/token/route";
import { issueMcpOAuthConsent, pkceS256Challenge, verifyMcpOAuthConsent } from "@/lib/mcp-oauth";

const endpoint = "https://conference.example/api/oauth/authorize";
const redirectUri = "https://client.example:8443/callback?existing=1";
const verifier = randomBytes(32).toString("base64url");
const params = () => new URLSearchParams({
  response_type: "code", client_id: "client_one", redirect_uri: redirectUri,
  code_challenge: pkceS256Challenge(verifier), code_challenge_method: "S256",
  resource: "https://conference.example/api/mcp", state: "state<&\"", scope: "mcp",
});
async function consent(query = params()) {
  const response = await authorize.GET(new NextRequest(`${endpoint}?${query}`));
  const html = await response.text();
  const document = new DOMParser().parseFromString(html, "text/html");
  const body = new URLSearchParams();
  for (const input of document.querySelectorAll("input")) body.set(input.name, input.value);
  body.set("decision", "approve");
  return { response, html, document, body };
}
async function post(body: URLSearchParams) {
  const handler = (authorize as Record<string, unknown>).POST;
  expect(handler, "authorization requires a POST handler").toBeTypeOf("function");
  return (handler as (req: NextRequest) => Promise<Response>)(new NextRequest(endpoint, { method: "POST", body }));
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXTAUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("CLERK_SECRET_KEY", "");
  mocks.userId = "user_admin"; mocks.metadata = { mcpAdmin: true };
  mocks.sessionId = "session_original";
  mocks.client.mockImplementation(async ({ where }) => ["client_one", "client_two"].includes(where.clientId) ? {
    clientId: where.clientId, clientName: 'Example <script>alert("x")</script>',
    redirectUris: [redirectUri, "https://other.example/callback"],
  } : null);
  mocks.createCode.mockImplementation(async ({ data }) => {
    mocks.findCode.mockImplementation(async ({ where }) => where.codeHash === data.codeHash ? { ...data, id: "code_one", usedAt: null } : null);
    return data;
  });
  mocks.useCode.mockResolvedValue({ count: 1 });
  mocks.createKey.mockResolvedValue({ id: "key_one" });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("MCP OAuth consent (#518)", () => {
  it("GET renders the exact client and redirect with truthful grant text and no code", async () => {
    const { response, document } = await consent();
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(mocks.createCode).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Example <script>alert("x")</script>');
    expect(document.querySelector("script")).toBeNull();
    expect(document.body.textContent).toContain("client.example:8443");
    expect(document.body.textContent).toContain(redirectUri);
    expect(document.body.textContent).toContain("Grant Event Administrator across all events with scopes: mcp, expenses:write, legal:write. This allows event content changes, including expense and legal changes, and does not grant system administration tools. If your account is a site administrator at token exchange, the token also receives homepage:write for site content changes. The requested scope does not narrow this grant.");
    expect(document.body.textContent).toContain("Client names are supplied by the client and are not verified.");
    expect(document.body.textContent).toContain("mcp, expenses:write, legal:write");
    expect(document.body.textContent).toContain("homepage:write");
    expect(document.body.textContent).toContain("site administrator at token exchange");
    expect(document.body.textContent).toContain("does not grant system administration tools");
    expect(document.querySelector("form")?.getAttribute("action")).toBe("/api/oauth/authorize");
    expect(document.querySelector("form")?.method).toBe("post");
    expect([...document.querySelectorAll("button")].map(b => b.textContent)).toEqual(["Deny", "Approve"]);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it.each(["missing", "wrong"])("refuses %s CSRF without issuing a code", async (kind) => {
    const body = params(); body.set("decision", "approve");
    if (kind === "wrong") body.set("csrf_token", "wrong");
    const response = await post(body);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.headers.get("location")).toBeNull();
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it.each([
    ["client_id", "client_two"], ["redirect_uri", "https://other.example/callback"],
    ["code_challenge", "x".repeat(43)], ["code_challenge_method", "plain"],
    ["resource", "https://other.example/api/mcp"], ["state", "other"], ["scope", "other"],
    ["response_type", "token"],
  ])("rejects changing %s after consent was rendered", async (field, value) => {
    const { body } = await consent(); body.set(field, value);
    const response = await post(body);
    expect(response.headers.get("location") ?? "").not.toMatch(/[?&]code=/);
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("rejects a forged signature of the correct length", async () => {
    const { body } = await consent();
    const signed = body.get("csrf_token")!;
    body.set("csrf_token", signed.slice(0, -1) + (signed.endsWith("a") ? "b" : "a"));
    expect((await post(body)).status).toBe(403);
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("rejects extending the expiry without a new signature", async () => {
    const { body } = await consent();
    const [expires, signature] = body.get("csrf_token")!.split(".");
    body.set("csrf_token", `${Number(expires) + 60_000}.${signature}`);
    expect((await post(body)).status).toBe(403);
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("rejects removing an explicitly signed PKCE method even though S256 is the default", async () => {
    const { body } = await consent(); body.delete("code_challenge_method");
    expect((await post(body)).status).toBe(403);
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("rejects duplicate fields and missing decisions", async () => {
    const { body } = await consent(); body.append("client_id", "client_two");
    expect((await post(body)).status).toBe(422);
    body.delete("client_id"); body.set("client_id", "client_one"); body.delete("decision");
    expect((await post(body)).status).toBe(422);
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("requires sign-in and MCP admin on GET", async () => {
    mocks.userId = "";
    const signedOut = (await consent()).response;
    expect(new URL(signedOut.headers.get("location")!).pathname).toBe("/sign-in");
    mocks.userId = "user_admin"; mocks.metadata = { mcpAdmin: false };
    const denied = (await consent()).response;
    expect(new URL(denied.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("rejects a form replayed after its ten-minute expiry", async () => {
    vi.useFakeTimers();
    const { body } = await consent();
    vi.advanceTimersByTime(10 * 60_000);
    const response = await post(body);
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("Consent expired or invalid. Start connecting again from your MCP client.");
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("rejects another signed-in admin using the first user's form", async () => {
    const { body } = await consent(); mocks.userId = "user_other";
    expect((await post(body)).status).toBe(403);
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it.each(["approve", "deny"])("rejects %s from a different session of the same admin", async decision => {
    const { body } = await consent(); body.set("decision", decision);
    mocks.sessionId = "session_new";
    // A client-supplied session field must not override Clerk's current session.
    body.set("sessionId", "session_original");
    const response = await post(body);
    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
    expect((await response.json()).error).toBe("Consent expired or invalid. Start connecting again from your MCP client.");
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it.each([null, undefined, ""])("fails closed on GET and POST with missing session id %s", async sessionId => {
    const { body } = await consent();
    mocks.sessionId = sessionId;
    const response = await post(body);
    expect(response.status).toBe(401);
    expect(response.headers.get("location")).toBeNull();
    const { response: getResponse, document } = await consent();
    expect(getResponse.status).toBe(307);
    expect(new URL(getResponse.headers.get("location")!).pathname).toBe("/sign-in");
    expect(document.querySelector('input[name="csrf_token"]')).toBeNull();
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("allows repeated approvals within the issuing session and expiry window", async () => {
    const { body } = await consent();
    const codes = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await post(body);
      expect(response.status).toBe(303);
      const code = new URL(response.headers.get("location")!).searchParams.get("code");
      expect(code).toBeTruthy();
      codes.push(code);
    }
    expect(codes[0]).not.toBe(codes[1]);
    expect(mocks.createCode).toHaveBeenCalledTimes(2);
  });
  it("consent helpers refuse an empty session id even if called outside the route", () => {
    const query = Object.fromEntries(params());
    expect(() => issueMcpOAuthConsent(mocks.userId, "", query))
      .toThrow("MCP OAuth consent requires a Clerk session id");
    const signed = issueMcpOAuthConsent(mocks.userId, "session_original", query);
    expect(verifyMcpOAuthConsent(mocks.userId, "", query, signed)).toBe(false);
  });
  it.each(["signed-out", "revoked"])("rechecks %s authentication on POST", async (kind) => {
    const { body } = await consent();
    if (kind === "signed-out") mocks.userId = "";
    else mocks.metadata = { mcpAdmin: false };
    const response = await post(body);
    expect(response.status).toBe(kind === "signed-out" ? 401 : 403);
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("Deny returns access_denied and exact state without a code", async () => {
    const { body } = await consent(); body.set("decision", "deny");
    const response = await post(body);
    expect(response.status).toBe(303);
    const target = new URL(response.headers.get("location")!);
    expect(target.searchParams.get("error")).toBe("access_denied");
    expect(target.searchParams.get("state")).toBe(params().get("state"));
    expect(target.searchParams.has("code")).toBe(false);
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it.each(["client_id", "redirect_uri"])("refuses unregistered %s before any redirect on GET and POST", async field => {
    const query = params(); query.set(field, "https://unregistered.example/");
    const { response } = await consent(query);
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    query.set("decision", "approve"); query.set("csrf_token", "wrong");
    const denied = await post(query);
    expect(denied.status).toBe(400);
    expect(denied.headers.get("location")).toBeNull();
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
  it("completes GET, approval POST and PKCE token exchange with the advertised authority", async () => {
    const { body } = await consent();
    const response = await post(body);
    expect(response.status).toBe(303);
    const target = new URL(response.headers.get("location")!);
    const code = target.searchParams.get("code");
    expect(code).toBeTruthy();
    expect(target.searchParams.get("state")).toBe(params().get("state"));
    const exchanged = await token(new NextRequest("https://conference.example/api/oauth/token", {
      method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code: code!,
        client_id: "client_one", redirect_uri: redirectUri, code_verifier: verifier }),
    }));
    expect(exchanged.status).toBe(200);
    const result = await exchanged.json();
    expect(result.scope).toBe("mcp expenses:write legal:write");
    expect(result.access_token).toMatch(/^cos_[0-9a-f]{48}$/);
    expect(mocks.createKey.mock.calls[0][0].data).toMatchObject({
      scopes: ["mcp", "expenses:write", "legal:write"], mcpRole: "event_admin", eventId: null,
    });
  });
  it("fails closed when signing secrets are missing", async () => {
    vi.stubEnv("NEXTAUTH_SECRET", "");
    expect((await consent()).response.status).toBe(500);
    expect(mocks.createCode).not.toHaveBeenCalled();
  });
});
