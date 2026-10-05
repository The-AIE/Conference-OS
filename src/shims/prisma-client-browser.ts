/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Browser/client-bundle entry for the `@prisma/client` specifier.
 * `client.ts` pulls in `node:process` / `node:path` and the Node runtime;
 * `browser.ts` exposes model types, enums, and the `Prisma` namespace
 * without a real `PrismaClient` constructor.
 */
export * from "../generated/prisma/browser";
