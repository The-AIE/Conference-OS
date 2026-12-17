/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "../helpers/component-render";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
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

vi.mock("../../src/app/(admin)/organizer/events/[slug]/crm/actions", () => ({
  setPipelineStageAction: vi.fn(),
}));

import PipelineBoard from "../../src/app/(admin)/organizer/events/[slug]/crm/pipeline/pipeline-board";

describe("PipelineBoard unmatched legacy deals", () => {
  it("renders every unmatched deal in the explicit deterministic bucket", () => {
    render(
      createElement(PipelineBoard, {
        slug: "event",
        stages: [
          {
            id: "stage-nurture-real",
            key: "nurture",
            name: "Nurture",
          },
        ],
        columns: { nurture: [] },
        unmatched: {
          key: "unmatched_legacy_stage",
          name: "Needs stage mapping",
          deals: [
            {
              id: "deal-unmatched",
              name: "Legacy Co",
              contactName: "Pat",
              contactEmail: "pat@legacy.test",
              tierName: "Bronze",
              stage: "qualified",
              href: "/organizer/events/event/crm/pipeline/deals/deal-unmatched",
              openTaskCount: 0,
              paid: false,
              invoiceSentDate: null,
            },
          ],
        },
      }),
    );

    const bucket = screen.getByRole("region", {
      name: "Needs stage mapping bucket",
    });
    expect(bucket.getAttribute("data-bucket-key")).toBe(
      "unmatched_legacy_stage",
    );
    expect(within(bucket).getByText("Needs stage mapping")).toBeTruthy();
    expect(
      within(bucket).getByRole("link", { name: "Legacy Co" }),
    ).toBeTruthy();
    expect(
      within(bucket).getByRole("button", { name: "→ Nurture" }),
    ).toBeTruthy();
  });
});

it.each([true, false])('board indicator depends on paid=%s even in a paid column', paid => {
  render(createElement(PipelineBoard, { slug: 'event', stages: [{ id: 'paid', key: 'paid', name: 'Paid' }],
    columns: { paid: [{ id: 'invoice-deal', name: 'Invoice deal', contactName: null, contactEmail: null, tierName: 'Gold', stage: 'paid', href: '/', openTaskCount: 0, paid, invoiceSentDate: '2026-12-17' }] },
    unmatched: { key: 'unmatched_legacy_stage', name: 'Needs stage mapping', deals: [] } }));
  expect(screen.queryByText('Invoiced') !== null).toBe(!paid);
});
