/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1166 — root layout reads middleware CSP nonce and passes it to
 * ClerkProviderWrapper. Source + lightweight unit checks (full layout
 * mount is covered elsewhere with heavy mocks).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type React from "react";
/** @vitest-environment jsdom */
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ClerkContextProvider, useUser } from "@clerk/shared/react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  headersGet: vi.fn(),
  cookiesGet: vi.fn(),
  clerkWrapperProps: [] as Array<Record<string, unknown>>,
  testModeBannerProps: [] as Array<Record<string, unknown>>,
  profile: null as { id: string } | null,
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
  cookies: async () => ({
    get: mocks.cookiesGet,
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
    return createElement(ClerkContextProvider, { initialState: { user: mocks.profile }, clerk: { loaded: true, user: mocks.profile, addListener: () => () => {} } } as never, children);
  },
}));
vi.mock("@/components/demo-discovery", () => ({
  SitewideDemoIndicator: () => null,
}));
vi.mock("@/components/test-mode-banner", () => ({
  TestModeBanner: (props: Record<string, unknown>) => {
    mocks.testModeBannerProps.push(props);
    return null;
  },
}));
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
vi.mock("sonner", () => ({ Toaster: () => createElement("div", { "data-toasts": "1" }) }));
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
vi.mock("@/lib/demo-mode-session-server", () => ({ readDemoSessionCookies: vi.fn(async () => ({ active: false, eventSlug: null })) }));
import { readDemoSessionCookies } from "@/lib/demo-mode-session-server";

import RootLayout from "../../src/app/layout";
import { CSP_NONCE_HEADER } from "../../src/lib/security-headers";

const root = process.cwd();

async function renderRootLayout(children: ReactNode = "page") {
  const tree = await RootLayout({ children });
  // Invoke component functions so the ClerkProviderWrapper mock records props.
  return renderToStaticMarkup(tree as React.ReactElement);
}

describe("root layout Clerk nonce plumbing (#1166)", () => {
  it.each(['/events/gated/confirmation', '/events/gated/access', '/reports/issued'])('keeps Clerk context on client navigation from %s without loading private chrome (#528)', async (pathname) => {
    mocks.headersGet.mockImplementation((name: string) => name === 'x-event-shell' ? 'minimal' : name === 'x-pathname' ? pathname : name === CSP_NONCE_HEADER ? 'navigation-nonce' : null);
    function Schedule() { const { isSignedIn } = useUser(); return createElement('p', null, `Schedule: ${isSignedIn ? 'signed in' : 'signed out'}`); }
    function Navigation() {
      const [schedule, navigate] = useState(false); return schedule ? createElement(Schedule) : createElement('a', { href: '/events/gated/schedule', onClick: (event: React.MouseEvent) => { event.preventDefault(); navigate(true); } }, 'View Schedule');
    }
    const tree = await RootLayout({ children: createElement(Navigation) }); const container = document.createElement('div'); const mounted = createRoot(container); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    try { await act(async () => mounted.render(tree.props.children.props.children));
      expect(container.innerHTML).toBe('<a href="/events/gated/schedule">View Schedule</a>');
      await act(async () => container.querySelector('a')!.click());
      expect(container.textContent).toBe('Schedule: signed out'); expect(mocks.clerkWrapperProps).toEqual([{ nonce: 'navigation-nonce' }]); expect(readDemoSessionCookies).not.toHaveBeenCalled();
    } finally { await act(async () => mounted.unmount()); }
  });
  beforeEach(() => {
    mocks.headersGet.mockReset(); mocks.cookiesGet.mockReset(); vi.mocked(readDemoSessionCookies).mockClear();
    mocks.clerkWrapperProps.length = 0;
    mocks.testModeBannerProps.length = 0;
    mocks.profile = null;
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

  it("passes the current display cookie value to the refresh-preserved Test Mode banner", async () => {
    mocks.headersGet.mockReturnValue(null);
    mocks.cookiesGet.mockReturnValue({ value: "speaker" });

    await renderRootLayout();

    expect(mocks.cookiesGet).toHaveBeenCalledWith("cos-test-mode-active");
    expect(mocks.testModeBannerProps).toEqual([
      { serverCookieValue: "speaker" },
    ]);
  });
});

it('ordinary group registration retains the root error boundary and toasts (#528)', async () => {
  mocks.headersGet.mockImplementation((name: string) => name === 'x-pathname' ? '/events/gated/register/group' : null);
  const html = await renderRootLayout();
  expect(html).toContain('data-error-boundary="1"'); expect(html).toContain('data-toasts="1"');
});

it.each(['full', 'minimal'])('retains the same signed-in profile in the %s registration shell (#528)', async (shell) => {
  mocks.profile = { id: 'same-profile' };
  mocks.headersGet.mockImplementation((name: string) => name === 'x-event-shell' ? shell : name === 'x-pathname' ? '/events/gated/register/group' : null);
  function Profile() {
    const { user } = useUser();
    return createElement('p', null, user?.id ?? 'anonymous');
  }
  expect(await renderRootLayout(createElement(Profile))).toContain('same-profile');
});
