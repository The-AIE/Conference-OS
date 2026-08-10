/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MCP_SYNTHETIC_CHECK_API_KEY_ENV,
  MCP_SYNTHETIC_CHECK_REQUEST_ID,
  resolveMcpSyntheticCheckOrigin,
  runMcpSyntheticCheck,
  type McpSyntheticCheckEnv,
} from "@/lib/mcp-synthetic-check";

const BASE = "https://probe.example.com";
const KEY = "cos_test_synthetic_key_deadbeef";

function envWithKey(
  overrides: Record<string, string | undefined> = {}
): McpSyntheticCheckEnv {
  return {
    NEXT_PUBLIC_APP_URL: BASE,
    [MCP_SYNTHETIC_CHECK_API_KEY_ENV]: KEY,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function healthyToolsBody() {
  return {
    jsonrpc: "2.0",
    id: MCP_SYNTHETIC_CHECK_REQUEST_ID,
    result: {
      tools: [{ name: "list_events", description: "…", inputSchema: {} }],
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("resolveMcpSyntheticCheckOrigin", () => {
  it("prefers VERCEL_URL over VERCEL_PROJECT_PRODUCTION_URL on Preview", () => {
    // Regression: resolvePublicAppOrigin prefers project production for SEO,
    // which would make a Preview cron self-check Production instead of itself.
    expect(
      resolveMcpSyntheticCheckOrigin({
        VERCEL_ENV: "preview",
        VERCEL_URL: "conference-os-git-feat-abc-the-aie.vercel.app",
        VERCEL_PROJECT_PRODUCTION_URL: "demo.conferenceos.io",
        NEXT_PUBLIC_APP_URL: "https://demo.conferenceos.io",
      })
    ).toBe("https://conference-os-git-feat-abc-the-aie.vercel.app");
  });

  it("uses VERCEL_URL when it is the only host set", () => {
    expect(
      resolveMcpSyntheticCheckOrigin({
        VERCEL_URL: "my-deploy.vercel.app",
      })
    ).toBe("https://my-deploy.vercel.app");
  });

  it("falls back to NEXT_PUBLIC_APP_URL when VERCEL_URL is absent", () => {
    expect(
      resolveMcpSyntheticCheckOrigin({
        NEXT_PUBLIC_APP_URL: "https://local.example.com",
        VERCEL_PROJECT_PRODUCTION_URL: "prod.example.com",
      })
    ).toBe("https://local.example.com");
  });

  it("falls back to VERCEL_PROJECT_PRODUCTION_URL when only that is set", () => {
    expect(
      resolveMcpSyntheticCheckOrigin({
        VERCEL_PROJECT_PRODUCTION_URL: "demo.conferenceos.io",
      })
    ).toBe("https://demo.conferenceos.io");
  });

  it("falls back to localhost when no host env is available", () => {
    expect(resolveMcpSyntheticCheckOrigin({})).toBe("http://localhost:3000");
  });
});

describe("runMcpSyntheticCheck", () => {
  it("targets the Preview deployment host, not project production", async () => {
    const previewHost = "conference-os-git-feat-preview-the-aie.vercel.app";
    const prodHost = "demo.conferenceos.io";
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(healthyToolsBody()));

    await runMcpSyntheticCheck({
      env: envWithKey({
        VERCEL_ENV: "preview",
        VERCEL_URL: previewHost,
        VERCEL_PROJECT_PRODUCTION_URL: prodHost,
        // Even when NEXT_PUBLIC_APP_URL points at production (common on Preview),
        // the probe must still hit this deployment.
        NEXT_PUBLIC_APP_URL: `https://${prodHost}`,
      }),
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://${previewHost}/api/mcp`);
    expect(url).not.toContain(prodHost);
  });

  it("skips cleanly when MCP_SYNTHETIC_CHECK_API_KEY is unset (no fetch)", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      runMcpSyntheticCheck({
        env: { NEXT_PUBLIC_APP_URL: BASE },
        fetchImpl: fetchMock,
      })
    ).resolves.toEqual({
      ok: true,
      skipped: true,
      reason: "not_configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips when the env var is only whitespace", async () => {
    const fetchMock = vi.fn();
    await expect(
      runMcpSyntheticCheck({
        env: envWithKey({ [MCP_SYNTHETIC_CHECK_API_KEY_ENV]: "   " }),
        fetchImpl: fetchMock,
      })
    ).resolves.toMatchObject({ skipped: true, reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns ok with toolCount and latencyMs on healthy tools/list", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({
          jsonrpc: "2.0",
          id: MCP_SYNTHETIC_CHECK_REQUEST_ID,
          result: {
            tools: [
              { name: "list_events", description: "…", inputSchema: {} },
              { name: "get_event", description: "…", inputSchema: {} },
            ],
          },
        })
      );

    let t = 1_000;
    const result = await runMcpSyntheticCheck({
      env: envWithKey(),
      fetchImpl: fetchMock,
      now: () => {
        const current = t;
        t += 42;
        return current;
      },
    });

    expect(result).toEqual({
      ok: true,
      toolCount: 2,
      latencyMs: 42,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/api/mcp`);
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      jsonrpc: "2.0",
      id: MCP_SYNTHETIC_CHECK_REQUEST_ID,
      method: "tools/list",
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("throws on non-200 HTTP status", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(
          {
            jsonrpc: "2.0",
            id: 0,
            error: { code: -32000, message: "Rate limit exceeded" },
          },
          429
        )
      );

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/HTTP 429/);
  });

  it("throws on HTTP 201 even with a valid-looking tools body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          jsonrpc: "2.0",
          id: MCP_SYNTHETIC_CHECK_REQUEST_ID,
          result: {
            tools: [{ name: "list_events", description: "…", inputSchema: {} }],
          },
        },
        201
      )
    );

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/HTTP 201/);
  });

  it("throws when JSON-RPC error field is present on 200", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        jsonrpc: "2.0",
        id: MCP_SYNTHETIC_CHECK_REQUEST_ID,
        error: { code: -32001, message: "Invalid API key" },
      })
    );

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/JSON-RPC error.*Invalid API key/);
  });

  it("throws when result.tools is an empty array", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        jsonrpc: "2.0",
        id: MCP_SYNTHETIC_CHECK_REQUEST_ID,
        result: { tools: [] },
      })
    );

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/empty tools list/);
  });

  it("throws when result.tools is missing", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        jsonrpc: "2.0",
        id: MCP_SYNTHETIC_CHECK_REQUEST_ID,
        result: {},
      })
    );

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/missing result\.tools/);
  });

  it("throws when the body is not JSON-RPC shaped", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ ok: true, tools: [{ name: "x" }] }));

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/malformed JSON-RPC/);
  });

  it("throws when JSON-RPC response id is missing", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        jsonrpc: "2.0",
        result: {
          tools: [{ name: "list_events", description: "…", inputSchema: {} }],
        },
      })
    );

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/malformed JSON-RPC/);
  });

  it("throws when JSON-RPC response id does not match the request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        jsonrpc: "2.0",
        id: "another-request",
        result: {
          tools: [{ name: "list_events", description: "…", inputSchema: {} }],
        },
      })
    );

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/malformed JSON-RPC/);
  });

  it("throws (does not swallow) on network / fetch rejection", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValue(new TypeError("fetch failed: getaddrinfo ENOTFOUND"));

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/network failure/);
  });

  it("throws when response body is not JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("<html>gateway error</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      })
    );

    await expect(
      runMcpSyntheticCheck({ env: envWithKey(), fetchImpl: fetchMock })
    ).rejects.toThrow(/non-JSON body/);
  });
});
