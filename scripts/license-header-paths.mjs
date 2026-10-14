/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Git pathspecs for the first-party files that must carry the copyright +
// SPDX header. Shared by scripts/add-copyright-headers.mjs (stamps) and
// tests/unit/license-headers.test.ts (enforces).
//
// Excluded on purpose:
// - prisma/migrations: checksums are recorded in production; editing an
//   applied migration breaks `prisma migrate deploy`.
// - .agents/skills and other third-party material: keeps its upstream
//   notice, listed in NOTICE.
export const LICENSE_HEADER_PATHSPECS = [
  "src/*.ts", "src/*.tsx", "src/**/*.ts", "src/**/*.tsx", "src/**/*.css",
  "prisma/*.ts", "prisma/**/*.ts", ":!prisma/migrations",
  "scripts/*.ts", "scripts/*.mjs", "scripts/*.js", "scripts/*.sh",
  "scripts/**/*.ts", "scripts/**/*.mjs", "scripts/**/*.js", "scripts/**/*.sh",
  "tests/**/*.ts", "tests/**/*.tsx", "tests/**/*.mjs", "tests/**/*.js",
  "verification/**/*.mjs", "verification/**/*.js",
  ":(glob)*.config.ts", ":(glob)*.config.mjs",
  ":!*.d.ts",
];

export const LICENSE_HEADER_MARKER = "SPDX-License-Identifier: AGPL-3.0-or-later";
export const LEGACY_HEADER_MARKER = "via any medium, is strictly prohibited.";
