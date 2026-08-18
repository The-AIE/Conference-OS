/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1157 — ConditionalUserButton auth-state branches. Uses the reusable RTL
 * harness (`tests/helpers/component-render.ts`) and `useUser` mock
 * (`tests/helpers/clerk-use-user.ts`).
 */

import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";
import {
  installClerkConfiguredEnv,
  resetMockUseUser,
  setMockUseUser,
} from "../helpers/clerk-use-user";

vi.mock("@clerk/nextjs", async () => {
  const { createClerkNextjsMock } = await import("../helpers/clerk-use-user");
  return createClerkNextjsMock();
});

vi.mock("@/components/account-user-button", () => ({
  AccountUserButton: () =>
    createElement(
      "div",
      { "data-testid": "account-user-button" },
      "Account user button"
    ),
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

const restoreClerkEnv = installClerkConfiguredEnv();

const { ConditionalUserButton } = await import(
  "../../src/components/clerk-provider-wrapper"
);

describe("ConditionalUserButton (#1157)", () => {
  beforeEach(() => {
    resetMockUseUser();
  });

  afterEach(() => {
    restoreClerkEnv();
  });

  it("renders nothing while auth state is not loaded", () => {
    // Signed-in + signInClassName would both produce UI if the !isLoaded
    // guard were removed — so an empty tree here is not a vacuous pass.
    setMockUseUser({ isLoaded: false, isSignedIn: true });
    // `as never` matches clerk-provider-wrapper-nonce.test.ts: createElement
    // overloads reject optional props on a component whose default is `= {}`.
    const { container } = render(
      createElement(ConditionalUserButton, {
        signInClassName: "sign-in-link",
      } as never)
    );

    expect(container.firstChild).toBeNull();
    expect(container.textContent).toBe("");
    expect(screen.queryByTestId("account-user-button")).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("renders AccountUserButton when signed in", () => {
    setMockUseUser({ isLoaded: true, isSignedIn: true });
    render(
      createElement(ConditionalUserButton, {
        signInClassName: "sign-in-link",
      } as never)
    );

    expect(screen.getByTestId("account-user-button")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("renders the Sign in link only when signed out and signInClassName is passed", () => {
    setMockUseUser({ isLoaded: true, isSignedIn: false });
    render(
      createElement(ConditionalUserButton, {
        signInClassName: "sign-in-link",
      } as never)
    );

    const link = screen.getByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/sign-in");
    expect(link.className).toBe("sign-in-link");
    expect(screen.queryByTestId("account-user-button")).toBeNull();
  });

  it("renders null when signed out and signInClassName is omitted (admin layout contract)", () => {
    // admin-layout-client mounts <ConditionalUserButton /> with no props.
    setMockUseUser({ isLoaded: true, isSignedIn: false });
    const { container } = render(createElement(ConditionalUserButton));

    expect(container.firstChild).toBeNull();
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(screen.queryByTestId("account-user-button")).toBeNull();
  });
});
