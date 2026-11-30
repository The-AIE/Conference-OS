/**
 * @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { cleanup, render } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/app/(public)/_components/legal-document-page", () => ({
  LegalDocumentPage: ({ fallback }: { fallback: ReactNode }) => fallback,
}));
import CookiePolicyPage from "@/app/(public)/cookies/page";
import PrivacyPolicyPage from "@/app/(public)/privacy/page";

afterEach(cleanup);

it.each([
  ["cookies", CookiePolicyPage],
  ["privacy", PrivacyPolicyPage],
] as const)("pins the full %s policy template text (#529)", (_name, Page) => {
  expect(Page().props.fallbackLastUpdated).toBe("2026-11-30");
  const { container } = render(createElement(Page));
  expect(container.textContent?.replace(/\s+/g, " ").trim()).toMatchSnapshot();
});
