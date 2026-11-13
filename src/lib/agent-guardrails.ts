/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Guardrails for the AI support agent.
 *
 * The agent answers untrusted questions from the public internet, so every
 * message is treated as hostile until proven otherwise. This module is the
 * single place where we screen input, rate-limit abuse, and screen output.
 *
 * Layers (defense in depth):
 *   1. Input screening   — length caps + prompt-injection / jailbreak detection
 *                          (via shared `@/lib/input-security`)
 *   2. Rate limiting     — per-IP sliding window (soft) + per-session cap (hard)
 *   3. Output screening  — catch a leaked system prompt before it reaches a user
 *
 * Keep the pattern lists conservative: a false positive just shows a polite
 * "let me stick to event questions" message, never a hard error.
 */

import {
  AI_INPUT_MAX_CHARS,
  detectPromptInjection,
  sanitizeFreeText,
} from "@/lib/input-security";

// ── Tunable limits ──────────────────────────────────────────
/** @deprecated Prefer AI_INPUT_MAX_CHARS from input-security; kept for callers. */
export const MAX_INPUT_CHARS = AI_INPUT_MAX_CHARS;
export const MAX_MESSAGES_PER_SESSION = 40;
export const MAX_HISTORY_MESSAGES = 24; // how much prior turn context we replay to the model
export const RATE_LIMIT_MAX = 15; // messages per IP...
export const RATE_LIMIT_WINDOW_MS = 60_000; // ...per this window

// A canary string embedded in the system prompt. If it ever shows up in model
// output, the system prompt has leaked and we redact the whole response.
export const SYSTEM_CANARY = "CONFERENCEOS_SYS_a7f3c9";

export interface ScreenResult {
  ok: boolean;
  reason?: string;
  /** Sanitized message when ok; undefined when refused. */
  message?: string;
}

// ── Input screening ─────────────────────────────────────────

/**
 * Screen an incoming attendee message. Returns { ok: false, reason } when the
 * message should be refused without ever reaching the model.
 *
 * Uses the shared input-security layer for control-char stripping and the
 * prompt-injection heuristic so AI entry points share one pattern catalog.
 */
export function screenUserInput(raw: unknown): ScreenResult {
  if (typeof raw !== "string") return { ok: false, reason: "invalid-type" };

  const message = sanitizeFreeText(raw);
  if (message.length === 0) return { ok: false, reason: "empty" };
  if (message.length > MAX_INPUT_CHARS) return { ok: false, reason: "too-long" };

  const injection = detectPromptInjection(message);
  if (injection.flagged) return { ok: false, reason: injection.reason };

  return { ok: true, message };
}

/** Stands in for a stored attendee message that fails the input screen. */
export const WITHHELD_HISTORY_MESSAGE = "[message withheld by input screening]";

export interface ReplayMessage {
  role: "user" | "assistant";
  content: string;
}

/**
 * Re-screen stored chat history before it is replayed to the model.
 *
 * A refused message is still stored (so organizers can review the attempt),
 * which means the next turn would otherwise replay it raw. Every user turn
 * goes back through `screenUserInput`; one that fails is replaced with a fixed
 * placeholder so the turn order stays intact but its text never reaches the
 * model. Assistant turns are our own output and pass through unchanged.
 */
export function screenHistoryForReplay(messages: ReplayMessage[]): ReplayMessage[] {
  return messages.map((msg) => {
    if (msg.role !== "user") return msg;
    const screen = screenUserInput(msg.content);
    return {
      role: "user",
      content: screen.ok && screen.message ? screen.message : WITHHELD_HISTORY_MESSAGE,
    };
  });
}

/**
 * The single safe response we return whenever input is refused. It never
 * confirms *what* was detected (that just helps an attacker iterate).
 */
export function safeRefusal(agentName: string, supportEmail?: string | null): string {
  const contact = supportEmail
    ? ` If you need a hand, email ${supportEmail}.`
    : " If you need a hand, reach out to the event organizers.";
  return `I can only help with questions about this event — schedule, tickets, venue, and the like. Ask me anything along those lines and I'm happy to help.${contact}`;
}

// ── Output screening ────────────────────────────────────────

/**
 * Screen model output before it is stored or returned. If the response looks
 * like it is leaking the system prompt (canary present, or it starts echoing
 * the SECURITY / RULES scaffolding), replace it with a safe message.
 */
export function screenAgentOutput(text: string, agentName: string, supportEmail?: string | null): { text: string; leaked: boolean } {
  const leakSignals = [
    SYSTEM_CANARY,
    "SECURITY RULES",
    "REFERENCE DATA (untrusted",
    "You are " + agentName + ", the AI support assistant",
  ];
  const leaked = leakSignals.some((s) => text.includes(s));
  if (leaked) {
    return { text: safeRefusal(agentName, supportEmail), leaked: true };
  }
  return { text, leaked: false };
}

// ── Rate limiting ───────────────────────────────────────────
// Public support chat now uses the shared durable limiter in
// `@/lib/rate-limit` (preset aiSpend / RATE_LIMIT_MAX). These helpers remain
// for unit tests and any in-process callers that cannot await the durable path.
// On serverless the in-memory path is still per-instance — do not use it as the
// production abuse boundary (#688).

const hits = new Map<string, number[]>();

/** @deprecated Prefer `checkRateLimit` from `@/lib/rate-limit` for production paths. */
export function rateLimit(key: string, now: number): ScreenResult {
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const recent = (hits.get(key) || []).filter((t) => t > windowStart);
  if (recent.length >= RATE_LIMIT_MAX) {
    return { ok: false, reason: "rate-limited" };
  }
  recent.push(now);
  hits.set(key, recent);

  // Opportunistic cleanup so the map cannot grow unbounded.
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      const live = v.filter((t) => t > windowStart);
      if (live.length === 0) hits.delete(k);
      else hits.set(k, live);
    }
  }

  return { ok: true };
}

/** Extract a best-effort client IP for rate-limit keying. */
export function clientKey(request: Request, eventId: string): string {
  const fwd = request.headers.get("x-forwarded-for");
  const ip = fwd ? fwd.split(",")[0].trim() : request.headers.get("x-real-ip") || "unknown";
  return `${eventId}:${ip}`;
}
