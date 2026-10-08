/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { redact, sanitizeData } from "./redact.mjs";

/**
 * @param {object} fields
 * @param {boolean} fields.ok
 * @param {string} fields.command
 * @param {string} fields.code
 * @param {string[]} [fields.errors]
 * @param {string[]} [fields.messages]
 * @param {string | null} [fields.ownerId]
 * @param {string | null} [fields.runId]
 * @param {string | null} [fields.revision]
 * @param {string | null} [fields.featureId]
 * @param {boolean} [fields.dryRun]
 * @param {Record<string, unknown>} [fields.data]
 */
export function result(fields) {
  const errors = [...new Set(fields.errors ?? (fields.ok ? [] : [fields.code]))];
  return {
    ok: fields.ok,
    command: fields.command,
    code: fields.code,
    errors,
    messages: (fields.messages ?? []).map((message) => redact(message)),
    ownerId: fields.ownerId ?? null,
    runId: fields.runId ?? null,
    revision: fields.revision ?? null,
    featureId: fields.featureId ?? null,
    dryRun: fields.dryRun === true,
    data: /** @type {Record<string, unknown>} */ (
      sanitizeData(fields.data ?? {})
    ),
  };
}

/**
 * @param {ReturnType<typeof result>} payload
 * @returns {string}
 */
export function humanReport(payload) {
  const lines = [
    `${payload.ok ? "ok" : "fail"} ${payload.command} (${payload.code})`,
  ];
  if (payload.ownerId) lines.push(`owner: ${payload.ownerId}`);
  if (payload.runId) lines.push(`run: ${payload.runId}`);
  if (payload.revision) lines.push(`revision: ${payload.revision}`);
  if (payload.featureId) lines.push(`feature: ${payload.featureId}`);
  if (payload.dryRun) lines.push("dry-run: no durable or external mutation");
  for (const message of payload.messages) lines.push(`- ${message}`);
  if (payload.data && Object.keys(payload.data).length > 0) {
    lines.push(JSON.stringify(payload.data, null, 2));
  }
  return `${lines.join("\n")}\n`;
}
