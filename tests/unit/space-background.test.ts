/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  serializeSpaceNumber,
  SpaceBackground,
} from "../../src/components/space-background";

function renderSpaceBackground(seed: number) {
  return renderToStaticMarkup(
    createElement(SpaceBackground, {
      seed,
      starCount: 40,
      shootingStarCount: 2,
      showConstellations: true,
    })
  );
}

describe("SpaceBackground", () => {
  it("serializes seeded values at stable CSS precision", () => {
    expect(serializeSpaceNumber(1 / 3)).toBe("0.33333");
    expect(serializeSpaceNumber(2)).toBe("2");

    const markup = renderSpaceBackground(111);
    const decimalValues = markup.match(/\d+\.(\d+)/g) ?? [];

    expect(decimalValues.length).toBeGreaterThan(0);
    expect(decimalValues.every((value) => value.split(".")[1].length <= 5)).toBe(
      true
    );
  });

  it("emits identical markup for the same seed", () => {
    const firstRender = renderSpaceBackground(111);

    expect(renderSpaceBackground(111)).toBe(firstRender);
    expect(renderSpaceBackground(112)).not.toBe(firstRender);
  });
});
