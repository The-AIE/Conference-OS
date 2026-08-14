/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1166 — root layout reads middleware CSP nonce and passes it to
 * ClerkProviderWrapper. Source + lightweight unit checks (full layout
 * mount is covered elsewhere with heavy mocks).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type React from "react";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  headersGet: vi.fn(),
  clerkWrapperProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/font/google", () => {
  const font = () => ({ variable: "--font-mock", className: "font-mock" });
  return {
    Geist: font,
    Geist_Mono: font,
    JetBrains_Mono: font,
    Montserrat: font,
  };
});

vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

vi.mock("next/headers", () => ({
  headers: async () => ({
    get: mocks.headersGet,
  }),
}));

vi.mock("@/lib/organization", () => ({
  getOrganization: vi.fn(async () => null),
}));

vi.mock("@/lib/public-app-url", () => ({
  resolvePublicAppOrigin: () => "https://example.com",
}));

vi.mock("@/lib/event-favicon", () => ({
  isUsableFaviconSourceUrl: () => true,
}));

vi.mock("@/components/bug-reporter", () => ({ BugReporter: () => null }));
vi.mock("@/components/clerk-provider-wrapper", () => ({
  ClerkProviderWrapper: (props: {
    children?: ReactNode;
    nonce?: string;
  }) => {
    const { children, ...rest } = props;
    mocks.clerkWrapperProps.push(rest);
    return createElement("div", { "data-clerk-wrapper": "1" }, children);
  },
}));
vi.mock("@/components/demo-discovery", () => ({
  SitewideDemoIndicator: () => null,
}));
vi.mock("@/components/test-mode-banner", () => ({ TestModeBanner: () => null }));
vi.mock("@/components/error-boundary", () => ({
  AppErrorBoundary: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-error-boundary": "1" }, children),
}));
vi.mock("@/components/pwa-register", () => ({ PwaRegister: () => null }));
vi.mock("@/components/sticky-countdown-bar", () => ({
  StickyCountdownBar: () => null,
}));
vi.mock("@/components/qa-walkthrough-panel", () => ({
  QaWalkthroughPanel: () => null,
}));
vi.mock("sonner", () => ({ Toaster: () => null }));
// Suspense needs a real child; keep it simple for static markup.
vi.mock("react", async () => {
  const actual = (await vi.importActual("react")) as typeof React;
  return {
    ...actual,
    Suspense: ({ children }: { children?: ReactNode }) =>
      createElement(actual.Fragment, null, children),
  };
});
vi.mock("../../src/app/globals.css", () => ({}));

import RootLayout from "../../src/app/layout";
import { CSP_NONCE_HEADER } from "../../src/lib/security-headers";

const root = process.cwd();

async function renderRootLayout(children: ReactNode = "page") {
  const tree = await RootLayout({ children });
  // Invoke component functions so the ClerkProviderWrapper mock records props.
  return renderToStaticMarkup(tree as React.ReactElement);
}

describe("root layout Clerk nonce plumbing (#1166)", () => {
  beforeEach(() => {
    mocks.headersGet.mockReset();
    mocks.clerkWrapperProps.length = 0;
  });

  it("source reads CSP_NONCE_HEADER and passes nonce to ClerkProviderWrapper", () => {
    const src = readFileSync(join(root, "src/app/layout.tsx"), "utf8");
    expect(src).toContain("CSP_NONCE_HEADER");
    expect(src).toContain('from "next/headers"');
    // Prefer conditional spread so absent nonce never becomes nonce={undefined}
    // or an empty attribute on the client boundary.
    expect(src).toMatch(
      /ClerkProviderWrapper\s+\{\.\.\.\(nonce\s*\?\s*\{\s*nonce\s*\}\s*:\s*\{\s*\}\s*\)\}/
    );
    expect(src).toContain("await headers()");
  });

  it("passes a present x-nonce header value to ClerkProviderWrapper", async () => {
    mocks.headersGet.mockImplementation((name: string) =>
      name === CSP_NONCE_HEADER ? "test-nonce-abc" : null
    );

    const html = await renderRootLayout();

    expect(html).toContain("page");
    expect(mocks.headersGet).toHaveBeenCalledWith(CSP_NONCE_HEADER);
    expect(mocks.clerkWrapperProps).toHaveLength(1);
    expect(mocks.clerkWrapperProps[0]).toEqual({ nonce: "test-nonce-abc" });
  });

  it("passes no nonce prop when the header is missing (no empty string)", async () => {
    mocks.headersGet.mockReturnValue(null);

    await renderRootLayout();

    expect(mocks.clerkWrapperProps).toHaveLength(1);
    expect(mocks.clerkWrapperProps[0].nonce).toBeUndefined();
    expect(mocks.clerkWrapperProps[0]).not.toHaveProperty("nonce");
  });

  it("treats empty-string header as absent", async () => {
    mocks.headersGet.mockImplementation((name: string) =>
      name === CSP_NONCE_HEADER ? "" : null
    );

    await renderRootLayout();

    expect(mocks.clerkWrapperProps).toHaveLength(1);
    expect(mocks.clerkWrapperProps[0].nonce).toBeUndefined();
    expect(mocks.clerkWrapperProps[0]).not.toHaveProperty("nonce");
  });
});
