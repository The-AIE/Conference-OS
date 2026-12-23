/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { hydrateRoot } from "react-dom/client";
import { ShowcaseFixture } from "./showcase-fixture";

declare global {
  interface Window {
    hydrateShowcase: (count: number) => void;
    hydrationErrors: string[];
  }
}
window.hydrationErrors = [];
window.hydrateShowcase = (count) => {
  hydrateRoot(
    document.getElementById("root")!,
    <ShowcaseFixture count={count} />,
    {
      onRecoverableError: (error) => window.hydrationErrors.push(String(error)),
    },
  );
};
