/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/** @vitest-environment jsdom */

/**
 * #1166 — CSP nonce must reach ClerkProvider so clerk-js loads under
 * script-src 'strict-dynamic'. Absent nonce is a complete no-op.
 */

import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clerkProviderCalls: Array<Record<string, unknown>> = [];

vi.mock("@clerk/nextjs", () => ({
  ClerkProvider: ({
    children,
    ...props
  }: {
    children?: ReactNode;
    nonce?: string;
    dynamic?: boolean;
  }) => {
    clerkProviderCalls.push({ ...props });
    return createElement("div", { "data-testid": "clerk-provider" }, children);
  },
  useUser: () => ({ isLoaded: true, isSignedIn: false }),
}));

vi.mock("@/components/account-user-button", () => ({
  AccountUserButton: () => null,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    className,
  }: {
    children?: ReactNode;
    href: string;
    className?: string;
  }) => createElement("a", { href, className }, children),
}));

// NEXT_PUBLIC_* are inlined at build; set a real-looking key so the wrapper
// mounts ClerkProvider (placeholder keys are intentionally treated as unconfigured).
const PREV_KEY = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_unit_nonce_1166";

// Import after env + mocks so isClerkConfigured sees the test key.
const { ClerkProviderWrapper } = await import(
  "../../src/components/clerk-provider-wrapper"
);

describe("ClerkProviderWrapper nonce (#1166)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    clerkProviderCalls.length = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("forwards a present nonce with dynamic to ClerkProvider", async () => {
    const nonce = "9mjCtLywI+O46hJHpdXG2Q==";

    await act(async () => {
      // children as 3rd arg (react/no-children-prop). `as never` satisfies
      // createElement's overload that wants children on props when the
      // component type marks children required.
      root.render(
        createElement(
          ClerkProviderWrapper,
          { nonce } as never,
          createElement("span", null, "child")
        )
      );
    });

    expect(clerkProviderCalls).toHaveLength(1);
    // #1168: both nonce and dynamic must ship together so clerk-js gets the
    // CSP nonce under script-src 'strict-dynamic'.
    expect(clerkProviderCalls[0]).toEqual({ nonce, dynamic: true });
    expect(container.textContent).toContain("child");
  });

  it("omits nonce and dynamic when absent (no crash, no empty nonce)", async () => {
    await act(async () => {
      root.render(
        createElement(
          ClerkProviderWrapper,
          {} as never,
          createElement("span", null, "child")
        )
      );
    });

    expect(clerkProviderCalls).toHaveLength(1);
    expect(clerkProviderCalls[0]).not.toHaveProperty("nonce");
    expect(clerkProviderCalls[0]).not.toHaveProperty("dynamic");
    expect(clerkProviderCalls[0].nonce).toBeUndefined();
    expect(clerkProviderCalls[0].dynamic).toBeUndefined();
  });

  it("does not forward an empty-string nonce (no nonce=\"\", no dynamic)", async () => {
    await act(async () => {
      root.render(
        createElement(
          ClerkProviderWrapper,
          { nonce: "" } as never,
          createElement("span", null, "child")
        )
      );
    });

    expect(clerkProviderCalls).toHaveLength(1);
    expect(clerkProviderCalls[0]).not.toHaveProperty("nonce");
    expect(clerkProviderCalls[0]).not.toHaveProperty("dynamic");
    // Guard against accidental nonce="" on the mock props object.
    expect(
      Object.prototype.hasOwnProperty.call(clerkProviderCalls[0], "nonce")
    ).toBe(false);
  });
});

// Restore env for any later suites in the same worker (vitest isolates by file
// by default, but be explicit).
afterEach(() => {
  if (PREV_KEY === undefined) {
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  } else {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = PREV_KEY;
  }
});
