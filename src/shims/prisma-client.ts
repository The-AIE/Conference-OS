/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Prisma 7's `prisma-client` generator emits TypeScript under
 * `src/generated/prisma` instead of `node_modules/@prisma/client`.
 * tsconfig `paths`, Next.js (webpack/turbopack), and vitest resolve the
 * package-root specifier `@prisma/client` here so existing named, type,
 * namespace (`Prisma`), enum-value, and dynamic imports keep working.
 * Subpaths such as `@prisma/client/runtime/client` still resolve to the
 * npm package — the generated client depends on them.
 */
export * from "../generated/prisma/client";
