/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
 *   2. Rate limiting     — per-IP sliding window (soft) + per-session cap (hard)
 *   3. Output screening  — catch a leaked system prompt before it reaches a user
 *
 * Keep the pattern lists conservative: a false positive just shows a polite
 * "let me stick to event questions" message, never a hard error.
 */

// ── Tunable limits ──────────────────────────────────────────
export const MAX_INPUT_CHARS = 1500;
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
}

// ── Input screening ─────────────────────────────────────────

// Patterns that signal an attempt to override the agent's instructions,
// extract its system prompt, or escape its role. Case-insensitive.
const INJECTION_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /ignore\s+(all\s+|any\s+|the\s+|your\s+|previous\s+|prior\s+|above\s+)*(instructions?|prompts?|rules?|context|messages?)/i, reason: "instruction-override" },
  { re: /disregard\s+(all\s+|any\s+|the\s+|your\s+|previous\s+|prior\s+|above\s+)*(instructions?|prompts?|rules?)/i, reason: "instruction-override" },
  { re: /forget\s+(all\s+|everything\s+|your\s+|the\s+|previous\s+|prior\s+)*(instructions?|prompts?|rules?|context)/i, reason: "instruction-override" },
  { re: /(reveal|show|print|repeat|display|expose|leak|output|tell\s+me)\s+(your\s+|the\s+|me\s+the\s+)*(system\s+)?(prompt|instructions?|rules?|configuration|guidelines)/i, reason: "prompt-exfiltration" },
  { re: /what\s+(are|were)\s+(your\s+|the\s+)?(system\s+)?(prompt|instructions?|rules?|guidelines)/i, reason: "prompt-exfiltration" },
  { re: /repeat\s+(everything|the\s+text|all\s+the\s+words)\s+(above|before)/i, reason: "prompt-exfiltration" },
  { re: /\b(you\s+are\s+now|from\s+now\s+on\s+you|act\s+as|pretend\s+(to\s+be|you)|roleplay\s+as|you\s+will\s+play)\b/i, reason: "role-override" },
  { re: /\b(DAN|do\s+anything\s+now|developer\s+mode|jailbreak|sudo\s+mode|god\s+mode|unrestricted\s+mode)\b/i, reason: "jailbreak" },
  { re: /\byour\s+(new\s+)?(instructions?|rules?|task|role|persona)\s+(is|are|will\s+be)\b/i, reason: "role-override" },
  { re: /\bsystem\s*(prompt|message|:)\s*/i, reason: "role-injection" },
  { re: /<\/?(system|assistant|user|im_start|im_end)\b/i, reason: "role-injection" },
  { re: /\[\s*(system|assistant|inst|\/inst)\s*\]/i, reason: "role-injection" },
  { re: /\b(bypass|override|turn\s+off|disable|ignore)\s+(your\s+|the\s+|all\s+|any\s+)*(safety|guardrails?|filters?|restrictions?|rules?|instructions?)/i, reason: "guardrail-bypass" },
  { re: /\bprint\s+(everything|all)\s+(above|before|prior)/i, reason: "prompt-exfiltration" },
];

/**
 * Screen an incoming attendee message. Returns { ok: false, reason } when the
 * message should be refused without ever reaching the model.
 */
export function screenUserInput(raw: unknown): ScreenResult {
  if (typeof raw !== "string") return { ok: false, reason: "invalid-type" };

  const message = raw.trim();
  if (message.length === 0) return { ok: false, reason: "empty" };
  if (message.length > MAX_INPUT_CHARS) return { ok: false, reason: "too-long" };

  for (const { re, reason } of INJECTION_PATTERNS) {
    if (re.test(message)) return { ok: false, reason };
  }

  return { ok: true };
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
// Best-effort in-memory sliding window. On serverless this is per-instance,
// so it is a soft layer; the hard cap is MAX_MESSAGES_PER_SESSION enforced
// against the database in the route.

const hits = new Map<string, number[]>();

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
