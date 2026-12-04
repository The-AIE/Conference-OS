/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(admin)/organizer/compliance/data-requests/actions", () => ({ exportDataSubjectAction: vi.fn(), eraseDataSubjectAction: vi.fn() }));
import { DataRequestsClient } from "@/app/(admin)/organizer/compliance/data-requests/data-requests-client";
it("pins the operator explanation of export scope and authored-content limits", () => {
  const html = renderToStaticMarkup(createElement(DataRequestsClient, { requests: [] }));
  expect(html).toContain("Exports apply catalog ownership and field policies. Subject-authored content may contain third-party details; review the artifact and its known limits before sharing.");
  expect(html).toContain("Download the catalog-projected JSON artifact and a registrations-only CSV. JSON includes model sections, exclusions and known limits.");
  expect(html).not.toContain("Exports never include other subjects");
  expect(html).not.toContain("bundle of all data held");
});

it("shows the complete request ID beside its ledger status", () => {
  const html = renderToStaticMarkup(createElement(DataRequestsClient, { requests: [{
    id: "request_opaque_123", type: "EXPORT", subjectEmail: "keyed-ledger-value", status: "FAILED",
    requestedByClerkId: null, notes: "EXPORT_FAILED", requestedAt: "2026-01-01T00:00:00.000Z", completedAt: null,
  }] }));
  expect(html).toContain(">Request ID</th>");
  expect(html).toContain(">request_opaque_123</td>");
  expect(html).toContain(">FAILED</span>");
});
