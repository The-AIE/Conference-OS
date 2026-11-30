/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/** Only the opaque ledger ID crosses the export failure boundary. */
export class SubjectExportError extends Error {
  constructor(readonly requestId?: string) {
    super("EXPORT_FAILED");
    this.name = "SubjectExportError";
  }
}
