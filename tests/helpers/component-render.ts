/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Reusable React Testing Library harness for component-render tests (#1157).
 *
 * Import this from jsdom-environment test files only. Those files must
 * declare `@vitest-environment jsdom` at the top, then:
 *
 *   import { render, screen } from "../helpers/component-render";
 *
 * Do not import it from the default node environment — cleanup touches
 * `document`. Vitest does not expose a global `afterEach` here (globals
 * are off), so RTL's auto-cleanup does not register; this module does.
 */

import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  if (typeof document !== "undefined") {
    cleanup();
  }
});

export { render, screen, within, cleanup } from "@testing-library/react";
export type { RenderOptions, RenderResult } from "@testing-library/react";
