/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
it("documents the delivered showcase interactions literally", () => {
  const guide = readFileSync("docs/user/event-setup-how-to.md", "utf8");
  expect(guide)
    .toContain(`Featured speakers use a horizontal scroller outside Broadside; Broadside keeps
its editorial list. Swipe with touch or a trackpad, use Previous/Next, or focus
the scroller and use Left/Right arrow keys (reversed in right-to-left layouts).
The decorative bar shows the scroll position. Tab reaches each speaker link and
brings it into view; clicking a card does not reposition it before the click.
Reduced motion makes paging instant.

Company marquees use one row below 16 usable entries and two counter-scrolling
rows at 16 or more. People without a photo do not count toward that threshold.
Pause scrolling stops both rows until Resume scrolling is selected; leaving a
hovered row does not cancel an explicit pause. Failed portraits disappear and
failed company logos show the company name in every copy, without changing row
assignment or loop timing. With reduced motion, the marquee becomes one static,
wrapping list with every entry shown once and no pause control.`);
});
