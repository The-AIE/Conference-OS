#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Owned Next.js server wrapper. The parent records this process's pid.
 * Shutdown signals only the child pid returned by spawn, never a process name.
 */

import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { redact } from "./lib/redact.mjs";

const args = new Map();
for (const arg of process.argv.slice(2)) {
  const eq = arg.indexOf("=");
  if (!arg.startsWith("--") || eq < 0) continue;
  args.set(arg.slice(2, eq), arg.slice(eq + 1));
}

const runId = args.get("run-id") ?? "";
const ownerId = args.get("owner-id") ?? "";
const port = Number(args.get("port"));
const revision = args.get("revision") ?? "";
const profile = args.get("profile") ?? "";
const evidence = args.get("evidence") ?? "";
const repo = args.get("repo") ?? "";

if (!runId || !ownerId || !profile || !evidence || !repo || !Number.isInteger(port)) {
  process.stderr.write("owned server is missing its run identity\n");
  process.exit(1);
}

const nextBin = path.join(repo, "node_modules", "next", "dist", "bin", "next");
mkdirSync(profile, { recursive: true });
mkdirSync(evidence, { recursive: true });
const log = createWriteStream(path.join(evidence, "server.log"), { flags: "a" });

function writeLog(chunk) {
  const text = redact(chunk.toString());
  if (/postgres(?:ql)?:\/\//i.test(text) || /\b(?:sk|pk|rk)_(?:live|test)_/.test(text)) {
    log.write("[redacted]\n");
    return;
  }
  log.write(text);
}

const child = spawn(process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)], {
  cwd: repo,
  env: { ...process.env, PORT: String(port), HOSTNAME: "127.0.0.1" },
  stdio: ["ignore", "pipe", "pipe"],
});

writeFileSync(
  path.join(profile, "instance.json"),
  `${JSON.stringify({
    pid: process.pid,
    childPid: child.pid,
    runId,
    ownerId,
    port,
    revision,
  })}\n`,
);

child.stdout.on("data", writeLog);
child.stderr.on("data", writeLog);

function shutdown() {
  if (child.pid && !child.killed) child.kill("SIGTERM");
}

process.on("SIGTERM", () => {
  shutdown();
});
process.on("SIGINT", () => {
  shutdown();
});

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
