/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import path from "node:path";

/**
 * Ownership is an exact argv identity on the recorded pid: owner, run,
 * revision, profile, port, and the owned-server executable. This module
 * never selects a process by name.
 */

/**
 * @param {number} pid
 * @returns {string}
 */
export function readProcessCommand(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return "";
  try {
    return execFileSync("ps", ["-ww", "-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * @param {number} pid
 * @returns {number | null}
 */
export function readParentPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const text = execFileSync("ps", ["-p", String(pid), "-o", "ppid="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const parent = Number(text);
    return Number.isInteger(parent) ? parent : null;
  } catch {
    return null;
  }
}

/**
 * @param {number} port
 * @returns {number[]}
 */
export function listListenPids(port) {
  try {
    const text = execFileSync(
      "lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const pids = text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => Number(line))
      .filter((pid) => Number.isInteger(pid));
    return [...new Set(pids)];
  } catch (error) {
    const status = /** @type {{ status?: number }} */ (error).status;
    if (status === 1) return [];
    throw error;
  }
}

/**
 * @param {string} command
 * @param {string} runId
 * @returns {boolean}
 */
export function commandOwnsRun(command, runId) {
  if (!command || !runId) return false;
  return command.split(/\s+/).includes(`--run-id=${runId}`);
}

/**
 * @param {string} command
 * @param {object} identity
 * @param {string} identity.runId
 * @param {string} identity.ownerId
 * @param {string} identity.revision
 * @param {string} identity.profile
 * @param {number} identity.port
 * @param {string} identity.executable
 * @returns {boolean}
 */
export function commandOwnsIdentity(command, identity) {
  if (!command || !identity) return false;
  const tokens = command.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return false;
  const executableName = path.basename(tokens[0] ?? "");
  if (executableName !== "node" && executableName !== "node.exe") return false;
  const expected = [
    identity.executable,
    `--run-id=${identity.runId}`,
    `--owner-id=${identity.ownerId}`,
    `--revision=${identity.revision}`,
    `--profile=${identity.profile}`,
    `--port=${identity.port}`,
  ];
  return expected.every((token) => typeof token === "string" && token.length > 0 && tokens.includes(token));
}

/**
 * @param {number} wrapperPid
 * @param {number} listenPid
 * @param {(pid: number) => number | null} parentOf
 * @returns {boolean}
 */
export function listenerOwnedBy(wrapperPid, listenPid, parentOf) {
  if (listenPid === wrapperPid) return true;
  let current = listenPid;
  for (let depth = 0; depth < 8; depth += 1) {
    const parent = parentOf(current);
    if (parent == null || parent <= 1 || parent === current) return false;
    if (parent === wrapperPid) return true;
    current = parent;
  }
  return false;
}

/**
 * Prove the recorded pid is this owner, run, revision, profile, executable,
 * and the sole listener on its port. A dead pid with a listener, or a live
 * pid whose command is someone else, is stale and must not be signaled.
 *
 * @param {object} options
 * @returns {{ ok: true, code: "ok" | "exited" } | { ok: false, code: string }}
 */
export function inspectOwnedProcess(options) {
  if (
    typeof options.processAlive !== "function" ||
    typeof options.listListenPids !== "function" ||
    typeof options.readCommand !== "function" ||
    typeof options.parentPid !== "function"
  ) {
    return { ok: false, code: "ambiguous-ownership" };
  }
  let listenPids;
  try {
    listenPids = options.listListenPids(options.port);
  } catch {
    return { ok: false, code: "ambiguous-ownership" };
  }
  if (!Array.isArray(listenPids)) return { ok: false, code: "ambiguous-ownership" };
  const alive = options.processAlive(options.pid) === true;
  if (!alive) {
    if (listenPids.length === 0) return { ok: true, code: "exited" };
    return { ok: false, code: "ambiguous-ownership" };
  }
  const command = options.readCommand(options.pid);
  if (/\b(?:pkill|killall)\b/.test(command)) return { ok: false, code: "unsafe-cleanup" };
  if (!commandOwnsIdentity(command, options)) return { ok: false, code: "ambiguous-ownership" };
  if (listenPids.length !== 1) return { ok: false, code: "ambiguous-ownership" };
  if (!listenerOwnedBy(options.pid, listenPids[0], options.parentPid)) {
    return { ok: false, code: "ambiguous-ownership" };
  }
  return { ok: true, code: "ok" };
}

/**
 * Signal one recorded pid only after inspectOwnedProcess proves the full
 * identity. Signal 0 is not used. Callers that merely probe liveness do that
 * themselves and still do not select by process name.
 *
 * @param {object} options
 * @param {number} options.pid
 * @param {string} options.runId
 * @param {(pid: number) => string} options.readCommand
 * @param {(pid: number, signal: NodeJS.Signals) => void} options.signal
 */
export function signalOwnedProcess(options) {
  const inspected = inspectOwnedProcess(options);
  if (!inspected.ok) return inspected;
  if (inspected.code === "exited") return inspected;
  options.signal(options.pid, "SIGTERM");
  return { ok: true, code: "ok" };
}
