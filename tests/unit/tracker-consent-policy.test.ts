/**
 * @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/app/(public)/_components/legal-document-page", () => ({
  LegalDocumentPage: ({ fallback }: { fallback: ReactNode }) => fallback,
}));
import { PRIVACY_POLICY_LAST_UPDATED } from "@/lib/privacy-policy-revision";
import CookiePolicyPage from "@/app/(public)/cookies/page";
import PrivacyPolicyPage from "@/app/(public)/privacy/page";

afterEach(cleanup);

it.each([
  ["cookies", CookiePolicyPage],
  ["privacy", PrivacyPolicyPage],
] as const)("pins the full %s policy template text (#529)", (_name, Page) => {
  expect(Page().props.fallbackLastUpdated).toBe(PRIVACY_POLICY_LAST_UPDATED);
  expect(PRIVACY_POLICY_LAST_UPDATED <= new Date().toISOString().slice(0, 10)).toBe(true);
  const { container } = render(createElement(Page));
  expect(container.textContent?.replace(/\s+/g, " ").trim()).toMatchSnapshot();
});

it("pins the organizer attribution guidance in full (#529)", () => {
  expect(JSON.stringify(readFileSync("docs/user/outreach-reporting-how-to.md", "utf8"))).toMatchSnapshot();
});
