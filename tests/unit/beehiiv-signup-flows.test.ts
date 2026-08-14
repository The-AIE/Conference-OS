/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BeehiivProvider } from "../../src/lib/esp/providers/beehiiv";

/**
 * #79 — real response shapes verified against a live Beehiiv publication
 * during development (list_signup_flows / list_subscribe_forms). This
 * file proves the provider's GET calls hit the right path and correctly
 * simplify Beehiiv's raw shape into this codebase's summary types.
 */

function jsonResponse(body: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
  } as Response;
}

describe("BeehiivProvider — signup flows / subscribe forms (#79)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function makeProvider() {
    return new BeehiivProvider({ apiKey: "test-key", publicationId: "pub_test" });
  }

  it("listSignupFlows GETs the right path and maps steps[0].url to entryUrl", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        signup_flows: [
          {
            id: "flow_1",
            name: "Recommendations Flow",
            default: true,
            steps: [{ url: "https://example.com/?modal=recommendations", external: false }],
          },
          { id: "flow_2", name: "No steps flow", default: false, steps: [] },
        ],
      }),
    );
    const provider = makeProvider();

    const flows = await provider.listSignupFlows();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.beehiiv.com/v2/publications/pub_test/signup_flows?per_page=100");
    expect(init.method).toBe("GET");

    expect(flows).toEqual([
      {
        id: "flow_1",
        name: "Recommendations Flow",
        isDefault: true,
        entryUrl: "https://example.com/?modal=recommendations",
      },
      { id: "flow_2", name: "No steps flow", isDefault: false, entryUrl: null },
    ]);
  });

  it("listSignupFlows returns an empty array when the API omits signup_flows entirely", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    const provider = makeProvider();
    await expect(provider.listSignupFlows()).resolves.toEqual([]);
  });

  it("listSignupFlows propagates a genuine API error (never silently swallowed)", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: "Unauthorized" }, false));
    const provider = makeProvider();
    await expect(provider.listSignupFlows()).rejects.toThrow("Unauthorized");
  });

  it("aborts on the configured timeout and names Beehiiv in the error", async () => {
    // #1322: mock must return a rejected Promise; void-return typing is wrong here
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- #1322: needs judgment
    fetchMock.mockImplementation(async () => {
      const timeout = new Error("The operation was aborted due to timeout");
      timeout.name = "TimeoutError";
      throw timeout;
    });
    const provider = new BeehiivProvider({
      apiKey: "test-key",
      publicationId: "pub_test",
      timeoutMs: 2_500,
    });

    await expect(provider.listSignupFlows()).rejects.toThrow(
      /Beehiiv API timeout after 2500ms/,
    );
    const [, options] = fetchMock.mock.calls[0];
    expect((options as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("listSubscribeForms GETs the right path and maps editor_url", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        subscribe_forms: [
          {
            id: "form_1",
            publication_id: "pub_test",
            name: "AllThingsAI.org Subscribe Form",
            editor_url: "https://app.beehiiv.com/subscribe_form_builder/form_1",
          },
        ],
      }),
    );
    const provider = makeProvider();

    const forms = await provider.listSubscribeForms();

    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.beehiiv.com/v2/publications/pub_test/subscribe_forms?per_page=100");
    expect(forms).toEqual([
      {
        id: "form_1",
        name: "AllThingsAI.org Subscribe Form",
        editorUrl: "https://app.beehiiv.com/subscribe_form_builder/form_1",
      },
    ]);
  });
});
