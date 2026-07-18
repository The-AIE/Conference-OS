/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EventSummaryChart } from "../../src/components/event-summary-chart";

describe("EventSummaryChart", () => {
  it("renders the sourced funnel as accessible static markup", () => {
    const markup = renderToStaticMarkup(createElement(EventSummaryChart));

    expect(markup).toContain('aria-labelledby="registration-funnel-title"');
    expect(markup).toContain("Overall registrations");
    expect(markup).toContain("3,477");
    expect(markup).toContain("Workshop seats (sold out)");
    expect(markup).toContain("1,600");
    expect(markup).toContain("width:100%");
    expect(markup).toContain("width:46%");
  });
});
