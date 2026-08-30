/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SponsorshipModeNav from "../../src/app/(admin)/organizer/events/[slug]/crm/pipeline/sponsorship-mode-nav";

describe("CRM sponsorship mode navigation (#1697)", () => {
  it("renders responsive, keyboard-focusable deep links with one current mode", () => {
    const markup = renderToStaticMarkup(
      createElement(SponsorshipModeNav, {
        slug: "summit",
        activeMode: "revenue",
      }),
    );

    expect(markup).toContain('aria-label="Sponsorship workspace mode"');
    expect(markup).toContain('data-testid="sponsorship-mode-nav"');
    expect(markup).toContain('href="/organizer/events/summit/crm/pipeline"');
    expect(markup).toContain(
      'href="/organizer/events/summit/crm/pipeline?mode=revenue"',
    );
    expect(markup.match(/aria-current="page"/g)).toHaveLength(1);
    expect(markup).toContain("grid-cols-2");
    expect(markup).toContain("min-h-11");
    expect(markup).toContain("focus-visible:ring-2");
  });
});
