/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Browser/client-bundle entry for the `@prisma/client` specifier.
 * `client.ts` pulls in `node:process` / `node:path` and the Node runtime;
 * `browser.ts` exposes model types, enums, and the `Prisma` namespace
 * without a real `PrismaClient` constructor.
 */
export * from "../generated/prisma/browser";
