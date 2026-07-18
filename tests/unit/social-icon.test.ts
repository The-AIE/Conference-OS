/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  SocialIcon,
  type SocialIconProps,
  type SocialPlatform,
} from "../../src/components/social-icon";

const platforms: SocialPlatform[] = [
  "linkedin",
  "x",
  "twitter",
  "youtube",
  "instagram",
  "github",
  "bluesky",
  "mastodon",
  "tiktok",
  "facebook",
  "website",
];

function renderIcon(props: SocialIconProps) {
  return renderToStaticMarkup(createElement(SocialIcon, props));
}

describe("SocialIcon", () => {
  it.each(platforms)("renders a currentColor %s icon", (platform) => {
    const markup = renderIcon({ platform });

    expect(markup).toContain('viewBox="0 0 24 24"');
    expect(markup).toContain('fill="currentColor"');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("<path");
  });

  it("renders legacy twitter values with the X glyph", () => {
    expect(renderIcon({ platform: "twitter" })).toBe(
      renderIcon({ platform: "x" })
    );
  });

  it("supports an accessible title when the icon is standalone", () => {
    const markup = renderIcon({
      platform: "youtube",
      title: "YouTube",
      className: "h-6 w-6",
    });

    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="YouTube"');
    expect(markup).toContain("<title>YouTube</title>");
    expect(markup).not.toContain("aria-hidden");
  });
});
