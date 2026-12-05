/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Fixture for #348. ESLint must warn (not error) on this import and call.
// Do not import it from product code.
import { requireAdmin } from "@/lib/auth";

export async function probeRequireAdmin(): Promise<unknown> {
  return requireAdmin();
}
