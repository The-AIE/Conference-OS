/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReactNode } from "react";

/**
 * Minimal chrome layout for iframe embeds (#137). No site nav, no Clerk
 * chrome, self-contained styles via globals.css.
 */
export default function EmbedLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 antialiased">
      {children}
    </div>
  );
}
