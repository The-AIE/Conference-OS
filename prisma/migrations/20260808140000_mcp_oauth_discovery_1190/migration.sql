-- #1190: MCP OAuth discovery — dynamic clients + authorization codes.
--
-- Additive only: two new tables. No changes to existing tables, columns,
-- or constraints. Enables RFC 8414/7591/9728 discovery so MCP clients can
-- complete one-click connector flows without pasting a Bearer token.
--
-- Guarded and re-runnable per house style: safe to replay against a
-- database that already has the tables.

-- CreateTable
CREATE TABLE IF NOT EXISTS "McpOAuthClient" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientName" TEXT,
    "redirectUris" TEXT[],
    "grantTypes" TEXT[] DEFAULT ARRAY['authorization_code']::TEXT[],
    "responseTypes" TEXT[] DEFAULT ARRAY['code']::TEXT[],
    "tokenEndpointAuthMethod" TEXT NOT NULL DEFAULT 'none',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpOAuthClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "McpOAuthAuthorizationCode" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "codeChallengeMethod" TEXT NOT NULL DEFAULT 'S256',
    "clerkUserId" TEXT NOT NULL,
    "resource" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpOAuthAuthorizationCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "McpOAuthClient_clientId_key"
    ON "McpOAuthClient"("clientId");

CREATE INDEX IF NOT EXISTS "McpOAuthClient_createdAt_idx"
    ON "McpOAuthClient"("createdAt");

CREATE UNIQUE INDEX IF NOT EXISTS "McpOAuthAuthorizationCode_codeHash_key"
    ON "McpOAuthAuthorizationCode"("codeHash");

CREATE INDEX IF NOT EXISTS "McpOAuthAuthorizationCode_clientId_idx"
    ON "McpOAuthAuthorizationCode"("clientId");

CREATE INDEX IF NOT EXISTS "McpOAuthAuthorizationCode_expiresAt_idx"
    ON "McpOAuthAuthorizationCode"("expiresAt");

CREATE INDEX IF NOT EXISTS "McpOAuthAuthorizationCode_clerkUserId_idx"
    ON "McpOAuthAuthorizationCode"("clerkUserId");

-- AddForeignKey
DO $$
BEGIN
    ALTER TABLE "McpOAuthAuthorizationCode"
        ADD CONSTRAINT "McpOAuthAuthorizationCode_clientId_fkey"
        FOREIGN KEY ("clientId") REFERENCES "McpOAuthClient"("clientId")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
