/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";
import { PrismaClient } from "@prisma/client";
import { assertDatabaseUrlTls } from "@/lib/database-url";

// Fail fast when a remote DATABASE_URL omits TLS (#503). Localhost is
// exempt; ALLOW_INSECURE_DATABASE_URL=1 is the deliberate opt-out.
assertDatabaseUrlTls();

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log:
      process.env.NODE_ENV === "development"
        ? ["query", "error", "warn"]
        : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
