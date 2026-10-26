#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * mint-mcp-key.mjs — issue the first ConferenceOS MCP API key.
 *
 * There is a bootstrap gap: `create_api_key` is an MCP tool, but it is
 * unavailable on the Clerk auth path (src/lib/mcp-server.ts), and no organizer
 * UI mints keys. So the very first key has to be created out of band. This is
 * that out-of-band step, and it is deliberately a script you run once rather
 * than a route someone could reach.
 *
 *   node scripts/mint-mcp-key.mjs --event example-conf-2027 --role event_admin
 *   node scripts/mint-mcp-key.mjs --role cos_admin --name "operator laptop"
 *
 * Roles (src/lib/mcp-acl.ts):
 *   speaker_admin  read + speakers and the CFP pipeline
 *   event_admin    everything speaker_admin can, plus update anything on ONE event
 *   cos_admin      everything, across every event, plus system tools
 *
 * event_admin and speaker_admin MUST be pinned to an event. Prefer them.
 * cos_admin is system-wide and should be rare.
 *
 * The token is printed ONCE and only its bcrypt hash is stored. Put it
 * straight into your password manager or the `claude mcp add` command — do not
 * paste it into chat, a ticket, or a commit.
 */
import { createPrismaClient } from "./lib/prisma-client.mjs";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";

const DEFAULT_SCOPES = {
  speaker_admin: ["mcp"],
  event_admin: ["mcp"],
  cos_admin: ["mcp"],
};

const { values } = parseArgs({
  options: {
    event: { type: "string" },
    role: { type: "string", default: "event_admin" },
    name: { type: "string" },
    "expires-in-days": { type: "string" },
    "created-by": { type: "string", default: "bootstrap-script" },
  },
});

const role = values.role;
if (!DEFAULT_SCOPES[role]) {
  console.error(`Unknown role "${role}". Use: ${Object.keys(DEFAULT_SCOPES).join(", ")}`);
  process.exit(1);
}
if (role !== "cos_admin" && !values.event) {
  console.error(`${role} keys must be scoped to an event. Pass --event <slug>.`);
  process.exit(1);
}

// Prisma 7 requires an explicit driver adapter; src/lib/db.ts uses PrismaPg.
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const prisma = createPrismaClient();

try {
  let eventId = null;
  let eventName = "(system-wide)";
  if (values.event) {
    const ev = await prisma.event.findUnique({
      where: { slug: values.event },
      select: { id: true, name: true },
    });
    if (!ev) {
      console.error(`No event with slug "${values.event}".`);
      process.exit(1);
    }
    eventId = ev.id;
    eventName = ev.name;
  }

  const token = `cos_${randomBytes(24).toString("hex")}`;
  const key = await prisma.apiKey.create({
    data: {
      name: values.name ?? `mcp ${role} ${values.event ?? "system"}`,
      keyHash: await bcrypt.hash(token, 10),
      keyPrefix: token.slice(0, 12),
      scopes: DEFAULT_SCOPES[role],
      mcpRole: role,
      eventId,
      expiresAt: values["expires-in-days"]
        ? new Date(Date.now() + Number(values["expires-in-days"]) * 86_400_000)
        : null,
      createdBy: values["created-by"],
    },
    select: { id: true, name: true, keyPrefix: true, mcpRole: true, expiresAt: true },
  });

  await prisma.auditLog.create({
    data: {
      actorType: "HUMAN",
      actorId: values["created-by"],
      action: "api_key.create",
      entityType: "ApiKey",
      entityId: key.id,
      metadata: { role, eventId, via: "mint-mcp-key.mjs" },
    },
  }).catch(() => { /* audit shape varies; never block key issuance on it */ });

  console.log(`\n  name     ${key.name}`);
  console.log(`  role     ${key.mcpRole}`);
  console.log(`  event    ${eventName}`);
  console.log(`  expires  ${key.expiresAt ? key.expiresAt.toISOString().slice(0, 10) : "never"}`);
  console.log(`\n  Shown once, stored only as a hash:\n`);
  console.log(`  ${token}\n`);
  console.log(`  Add it to Claude Code:\n`);
  console.log(`  claude mcp add --transport http conferenceos \\`);
  console.log(`    ${mcpEndpoint()} \\`);
  console.log(`    --header "Authorization: Bearer ${token}"\n`);
} finally {
  await prisma.$disconnect();
}

/** This deployment's MCP endpoint, from NEXT_PUBLIC_APP_URL; a placeholder when unset. */
function mcpEndpoint() {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");
  return `${base || "<your-app-url>"}/api/mcp`;
}
