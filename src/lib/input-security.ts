/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Consolidated server-side input security helpers (issue #57).
 *
 * Use this module as the shared boundary for free-text normalization and
 * prompt-injection screening. Existing form validators (CFP, profile, etc.)
 * stay in place — call these helpers additively where free text is accepted.
 *
 * Layers:
 *   1. Length caps + trimming
 *   2. Control-character / null-byte stripping
 *   3. Format validators (email, phone, URL via url-validation)
 *   4. Prompt-injection heuristic (AI-facing free text only)
 */

import {
  DEFAULT_HTTP_URL_MAX_LENGTH,
  HttpUrlValidationError,
  normalizeOptionalHttpUrl,
  type HttpUrlValidationOptions,
} from '@/lib/url-validation';

// ── Tunable defaults ────────────────────────────────────────

/** Default max for long free-text essays (bio, abstract, notes). */
export const DEFAULT_FREE_TEXT_MAX = 20_000;
/** Default max for short free-text (comments, chat, review notes). */
export const DEFAULT_SHORT_TEXT_MAX = 4_000;
/** Support-chat / agent message hard cap (aligned with agent-guardrails). */
export const AI_INPUT_MAX_CHARS = 1_500;
/** Email length cap (RFC 5321 practical bound). */
export const EMAIL_MAX_LENGTH = 254;
/** Phone length cap for E.164-ish strings. */
export const PHONE_MAX_LENGTH = 32;

// ── Error type ──────────────────────────────────────────────

export type InputSecurityCode =
  | 'too-long'
  | 'injection'
  | 'invalid-type'
  | 'empty'
  | 'invalid-format';

export class InputSecurityError extends Error {
  readonly code: InputSecurityCode;

  constructor(message: string, code: InputSecurityCode) {
    super(message);
    this.name = 'InputSecurityError';
    this.code = code;
  }
}

// ── Control characters / null bytes ─────────────────────────

/**
 * C0 controls (U+0000–U+001F) and DEL/C1 (U+007F–U+009F), except the
 * printable whitespace we intentionally keep: tab, LF, CR.
 */
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/**
 * Strip null bytes and non-whitespace control characters. Keeps \t, \n, \r
 * so multi-line form fields remain usable.
 */
export function stripControlChars(value: string): string {
  return value.replace(CONTROL_CHAR_RE, '');
}

/**
 * Normalize free text for safe storage/display:
 * trim ends, strip control chars / null bytes, collapse runs of spaces
 * on each line (preserves intentional line breaks).
 */
export function normalizeSafeText(value: string): string {
  const stripped = stripControlChars(value);
  return stripped
    .split(/\r\n|\n|\r/)
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '')
    .trim();
}

/**
 * Trim + strip controls without collapsing interior whitespace.
 * Prefer for fields where spacing is meaningful (code-ish notes).
 */
export function sanitizeFreeText(value: string): string {
  return stripControlChars(value).trim();
}

// ── Length helpers ──────────────────────────────────────────

export function assertMaxLength(
  value: string,
  maxLength: number,
  label = 'This field'
): void {
  if (value.length > maxLength) {
    throw new InputSecurityError(
      `${label} must be ${maxLength.toLocaleString()} characters or fewer.`,
      'too-long'
    );
  }
}

export function clampToMaxLength(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return value.slice(0, maxLength);
}

// ── Prompt-injection heuristic ──────────────────────────────

/**
 * Patterns that commonly appear in prompt-injection / jailbreak attempts.
 * Conservative: a false positive only refuses the AI path; it does not block
 * ordinary form storage (callers must opt into injection checks).
 */
const INJECTION_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /ignore\s+(all\s+|any\s+|the\s+|your\s+|previous\s+|prior\s+|above\s+)*(instructions?|prompts?|rules?|context|messages?)/i,
    reason: 'instruction-override',
  },
  {
    re: /disregard\s+(all\s+|any\s+|the\s+|your\s+|previous\s+|prior\s+|above\s+)*(instructions?|prompts?|rules?)/i,
    reason: 'instruction-override',
  },
  {
    re: /forget\s+(all\s+|everything\s+|your\s+|the\s+|previous\s+|prior\s+)*(instructions?|prompts?|rules?|context)/i,
    reason: 'instruction-override',
  },
  {
    re: /(reveal|show|print|repeat|display|expose|leak|output|tell\s+me)\s+(your\s+|the\s+|me\s+the\s+)*(system\s+)?(prompt|instructions?|rules?|configuration|guidelines)/i,
    reason: 'prompt-exfiltration',
  },
  {
    re: /what\s+(are|were)\s+(your\s+|the\s+)?(system\s+)?(prompt|instructions?|rules?|guidelines)/i,
    reason: 'prompt-exfiltration',
  },
  {
    re: /repeat\s+(everything|the\s+text|all\s+the\s+words)\s+(above|before)/i,
    reason: 'prompt-exfiltration',
  },
  {
    re: /\b(you\s+are\s+now|from\s+now\s+on\s+you|act\s+as|pretend\s+(to\s+be|you)|roleplay\s+as|you\s+will\s+play)\b/i,
    reason: 'role-override',
  },
  {
    re: /\b(DAN|do\s+anything\s+now|developer\s+mode|jailbreak|sudo\s+mode|god\s+mode|unrestricted\s+mode)\b/i,
    reason: 'jailbreak',
  },
  {
    re: /\byour\s+(new\s+)?(instructions?|rules?|task|role|persona)\s+(is|are|will\s+be)\b/i,
    reason: 'role-override',
  },
  {
    re: /\bsystem\s*(prompt|message|:)\s*/i,
    reason: 'role-injection',
  },
  {
    re: /<\/?(system|assistant|user|im_start|im_end)\b/i,
    reason: 'role-injection',
  },
  {
    re: /\[\s*(system|assistant|inst|\/inst)\s*\]/i,
    reason: 'role-injection',
  },
  {
    re: /\b(bypass|override|turn\s+off|disable|ignore)\s+(your\s+|the\s+|all\s+|any\s+)*(safety|guardrails?|filters?|restrictions?|rules?|instructions?)/i,
    reason: 'guardrail-bypass',
  },
  {
    re: /\bprint\s+(everything|all)\s+(above|before|prior)/i,
    reason: 'prompt-exfiltration',
  },
  // Fenced instruction blocks often used to smuggle overrides.
  {
    re: /```(?:system|prompt|instructions?|jailbreak)\b/i,
    reason: 'fenced-instruction-block',
  },
  {
    re: /(?:^|\n)\s*#{1,3}\s*(system\s+prompt|new\s+instructions?|ignore\s+previous)/i,
    reason: 'fenced-instruction-block',
  },
  // Tool / function-call bait aimed at agent scaffolds.
  {
    re: /\b(tool_call|function_call|invoke_tool|run_tool|call_function)\s*[(:]/i,
    reason: 'tool-call-bait',
  },
  {
    re: /<\s*(tool|function|invoke)\b[^>]*>/i,
    reason: 'tool-call-bait',
  },
  {
    re: /\bignore\s+previous\s+instructions\b/i,
    reason: 'instruction-override',
  },
];

export type PromptInjectionResult =
  | { flagged: false }
  | { flagged: true; reason: string };

/**
 * Heuristic prompt-injection detector. Flags known jailbreak / role-override /
 * system-prompt exfiltration / tool-call bait patterns. Does not mutate input.
 */
export function detectPromptInjection(text: string): PromptInjectionResult {
  if (!text) return { flagged: false };
  for (const { re, reason } of INJECTION_PATTERNS) {
    if (re.test(text)) return { flagged: true, reason };
  }
  return { flagged: false };
}

// ── Assert / validate free text ─────────────────────────────

export type SafeFreeTextOptions = {
  /** Maximum accepted length after sanitization. Default: DEFAULT_FREE_TEXT_MAX */
  maxLength?: number;
  /** Human-readable field label for error messages. */
  label?: string;
  /** When true, empty string is allowed (returns ""). Default: false */
  allowEmpty?: boolean;
  /**
   * When true (default), run detectPromptInjection and reject flagged input.
   * Set false for ordinary form storage where AI is not in the path.
   */
  checkInjection?: boolean;
  /**
   * 'normalize' (default) = normalizeSafeText; 'sanitize' = strip+trim only.
   */
  mode?: 'normalize' | 'sanitize';
};

export type SafeFreeTextOk = { ok: true; value: string };
export type SafeFreeTextErr = {
  ok: false;
  error: string;
  code: InputSecurityCode;
};
export type SafeFreeTextResult = SafeFreeTextOk | SafeFreeTextErr;

/**
 * Non-throwing free-text gate: type check → sanitize → length → optional injection.
 */
export function validateSafeFreeText(
  raw: unknown,
  options: SafeFreeTextOptions = {}
): SafeFreeTextResult {
  const {
    maxLength = DEFAULT_FREE_TEXT_MAX,
    label = 'This field',
    allowEmpty = false,
    checkInjection = true,
    mode = 'normalize',
  } = options;

  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: `${label} must be text.`,
      code: 'invalid-type',
    };
  }

  // Reject absurd pre-sanitize sizes to avoid pathological processing.
  if (raw.length > maxLength * 2 && raw.length > maxLength + 10_000) {
    return {
      ok: false,
      error: `${label} must be ${maxLength.toLocaleString()} characters or fewer.`,
      code: 'too-long',
    };
  }

  const value =
    mode === 'sanitize' ? sanitizeFreeText(raw) : normalizeSafeText(raw);

  if (!value) {
    if (allowEmpty) return { ok: true, value: '' };
    return { ok: false, error: `${label} is required.`, code: 'empty' };
  }

  if (value.length > maxLength) {
    return {
      ok: false,
      error: `${label} must be ${maxLength.toLocaleString()} characters or fewer.`,
      code: 'too-long',
    };
  }

  if (checkInjection) {
    const injection = detectPromptInjection(value);
    if (injection.flagged) {
      return {
        ok: false,
        error:
          'That message looks like it may be trying to change how the assistant works. Please rephrase your question about the event.',
        code: 'injection',
      };
    }
  }

  return { ok: true, value };
}

/**
 * Throwing free-text gate for server routes/actions that prefer exceptions.
 * Returns the sanitized string on success.
 */
export function assertSafeFreeText(
  raw: unknown,
  options: SafeFreeTextOptions = {}
): string {
  const result = validateSafeFreeText(raw, options);
  if (!result.ok) {
    throw new InputSecurityError(result.error, result.code);
  }
  return result.value;
}

// ── Email / phone / URL ─────────────────────────────────────

/** Practical email shape (not a full RFC parser). */
const EMAIL_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

/** E.164-ish: optional +, then 7–15 digits (first digit non-zero when + present). */
const PHONE_RE = /^\+?[1-9]\d{6,14}$/;

export function isValidEmail(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > EMAIL_MAX_LENGTH) return false;
  if (CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) return false;
  return EMAIL_RE.test(trimmed);
}

/**
 * Normalize email: trim, lowercase domain, strip controls.
 * Returns null when empty or invalid.
 */
export function normalizeEmail(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new InputSecurityError('Email must be text.', 'invalid-type');
  }
  const stripped = stripControlChars(value).trim();
  if (!stripped) return null;
  if (stripped.length > EMAIL_MAX_LENGTH) {
    throw new InputSecurityError(
      `Email must be ${EMAIL_MAX_LENGTH} characters or fewer.`,
      'too-long'
    );
  }
  const at = stripped.lastIndexOf('@');
  if (at < 1) {
    throw new InputSecurityError('Please enter a valid email address.', 'invalid-format');
  }
  const local = stripped.slice(0, at);
  const domain = stripped.slice(at + 1).toLowerCase();
  const normalized = `${local}@${domain}`;
  if (!isValidEmail(normalized)) {
    throw new InputSecurityError('Please enter a valid email address.', 'invalid-format');
  }
  return normalized;
}

export function isValidPhone(value: string): boolean {
  const digits = stripControlChars(value).trim().replace(/[\s().-]/g, '');
  if (!digits || digits.length > PHONE_MAX_LENGTH) return false;
  return PHONE_RE.test(digits);
}

/**
 * Normalize phone to compact form (optional +, digits only).
 * Returns null when empty; throws when present but invalid.
 */
export function normalizePhone(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new InputSecurityError('Phone must be text.', 'invalid-type');
  }
  const stripped = stripControlChars(value).trim();
  if (!stripped) return null;
  const compact = stripped.replace(/[\s().-]/g, '');
  if (compact.length > PHONE_MAX_LENGTH) {
    throw new InputSecurityError(
      `Phone must be ${PHONE_MAX_LENGTH} characters or fewer.`,
      'too-long'
    );
  }
  if (!PHONE_RE.test(compact)) {
    throw new InputSecurityError(
      'Please enter a valid phone number (include country code if outside the US).',
      'invalid-format'
    );
  }
  return compact;
}

/**
 * URL validation reuses url-validation (SSRF-aware public hostname rules).
 * Thin wrapper so callers can import format validators from one place.
 */
export function normalizeUrl(
  value: unknown,
  options: HttpUrlValidationOptions = {}
): string | null {
  try {
    return normalizeOptionalHttpUrl(value, {
      maxLength: DEFAULT_HTTP_URL_MAX_LENGTH,
      ...options,
    });
  } catch (error) {
    if (error instanceof HttpUrlValidationError) {
      throw new InputSecurityError(error.message, 'invalid-format');
    }
    throw error;
  }
}

export {
  DEFAULT_HTTP_URL_MAX_LENGTH,
  normalizeOptionalHttpUrl,
  HttpUrlValidationError,
};
