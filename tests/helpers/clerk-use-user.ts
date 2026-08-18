/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Reusable Clerk `useUser` mock for component-render tests (#1157).
 *
 * Future Clerk-gated UI tests should import this rather than inlining a
 * one-off mock. In the test file:
 *
 *   vi.mock("@clerk/nextjs", async () => {
 *     const { createClerkNextjsMock } = await import("../helpers/clerk-use-user");
 *     return createClerkNextjsMock();
 *   });
 *
 *   const restoreClerkEnv = installClerkConfiguredEnv();
 *   const { ComponentUnderTest } = await import("../../src/...");
 *
 * Then per case: `setMockUseUser({ isLoaded: true, isSignedIn: false })`.
 *
 * `installClerkConfiguredEnv()` must run BEFORE the component module is
 * imported — `isClerkConfigured` is a module-level const.
 */

import { createElement, type ReactNode } from "react";

export type MockUseUserState = {
  isLoaded: boolean;
  isSignedIn: boolean;
  user: unknown;
};

const mockUseUserState: MockUseUserState = {
  isLoaded: false,
  isSignedIn: false,
  user: null,
};

/** Publishable key that is not a placeholder, so `isClerkConfigured` is true. */
export const CLERK_TEST_PUBLISHABLE_KEY =
  "pk_test_component_render_harness_1157";

export function setMockUseUser(next: Partial<MockUseUserState>): void {
  Object.assign(mockUseUserState, next);
}

export function resetMockUseUser(): void {
  mockUseUserState.isLoaded = false;
  mockUseUserState.isSignedIn = false;
  mockUseUserState.user = null;
}

export function getMockUseUser(): MockUseUserState {
  return { ...mockUseUserState };
}

/**
 * Factory for `vi.mock("@clerk/nextjs", ...)`. `useUser` reads live mutable
 * state so tests can flip signed-in / loaded without remocking the module.
 */
export function createClerkNextjsMock() {
  return {
    useUser: () => ({
      isLoaded: mockUseUserState.isLoaded,
      isSignedIn: mockUseUserState.isSignedIn,
      user: mockUseUserState.user,
    }),
    ClerkProvider: ({ children }: { children?: ReactNode }) =>
      createElement("div", { "data-testid": "clerk-provider" }, children),
  };
}

/** Set a real-looking publishable key. Returns a restore function. */
export function installClerkConfiguredEnv(): () => void {
  const previous = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = CLERK_TEST_PUBLISHABLE_KEY;
  return () => {
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    } else {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = previous;
    }
  };
}
