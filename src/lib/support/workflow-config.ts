/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Per-queue support workflow configuration (#879).
 *
 * SupportQueue has no JSON settings column yet (schema frozen for this PR).
 * Config is stored as non-secret `EventIntegration` rows:
 *   integrationId = "support-workflows"
 *   config = SupportWorkflowsConfig
 *
 * When the row is missing, `resolveQueueWorkflowConfig` applies the defaults
 * below (and documents them so #878 settings UI can surface the same shape).
 */

export const SUPPORT_WORKFLOWS_INTEGRATION_ID = 'support-workflows' as const;

export type SupportCasePriorityName =
  | 'LOW'
  | 'NORMAL'
  | 'HIGH'
  | 'URGENT';

/**
 * Keyword trigger rule — DATA, not code branches.
 * Example: { keywords: ["refund"], setPriority: "HIGH", targetQueueSlug: "tickets" }
 */
export type KeywordTriggerRule = {
  /** Case-insensitive substrings matched against subject + body text. */
  keywords: string[];
  /** `any` (default) = at least one keyword; `all` = every keyword must match. */
  match?: 'any' | 'all';
  /** Raise priority to at least this level when the rule fires. */
  setPriority?: SupportCasePriorityName;
  /** Move the case to this queue slug within the same event. */
  targetQueueSlug?: string;
};

export type SupportWorkflowQueueConfig = {
  /** Optional email for new-case owner notify (falls back to Event.supportEmail). */
  ownerEmail?: string | null;
  /** Send templated auto-ack on first inbound of a new case. Default true. */
  autoAckEnabled?: boolean;
  /**
   * Auto-ack body template. Placeholders: {{caseNumber}}, {{caseToken}},
   * {{eventName}}, {{queueName}}, {{subject}}.
   */
  autoAckTemplate?: string | null;
  /**
   * PENDING cases with no inbound for this many days get a reminder nudge.
   * Default 7. Set 0 to disable nudges.
   */
  idleNudgeDays?: number;
  /**
   * PENDING cases with no inbound for this many days are auto-closed.
   * Default 14. Null / 0 = never auto-close.
   */
  idleAutoCloseDays?: number | null;
  /**
   * Per-queue keyword triggers. When omitted, DEFAULT_KEYWORD_TRIGGERS apply
   * at the event-defaults level only (not duplicated per queue unless set).
   */
  keywordTriggers?: KeywordTriggerRule[];
  /**
   * #893 CSAT: send one-tap satisfaction email when a case is RESOLVED.
   * Default **false** until an organizer enables it per queue.
   */
  csatEnabled?: boolean;
};

/**
 * Full EventIntegration.config payload for support-workflows.
 */
export type SupportWorkflowsConfig = {
  /** Master switch. Default true when the row is absent. */
  enabled?: boolean;
  /** Defaults for every queue unless overridden under `queues[slug]`. */
  defaults?: SupportWorkflowQueueConfig;
  /** Per-queue overrides keyed by SupportQueue.slug. */
  queues?: Record<string, SupportWorkflowQueueConfig>;
};

/** Sensible idle defaults when no config row exists. */
export const DEFAULT_IDLE_NUDGE_DAYS = 7;
export const DEFAULT_IDLE_AUTO_CLOSE_DAYS = 14;

/**
 * Default keyword trigger DATA (not hard-coded switch logic).
 * Organizers override via EventIntegration config / future settings UI (#878).
 */
export const DEFAULT_KEYWORD_TRIGGERS: readonly KeywordTriggerRule[] = [
  {
    keywords: ['refund'],
    setPriority: 'HIGH',
    targetQueueSlug: 'tickets',
  },
  {
    keywords: ['chargeback', 'dispute'],
    match: 'any',
    setPriority: 'URGENT',
    targetQueueSlug: 'tickets',
  },
  {
    keywords: ['visa letter', 'invitation letter'],
    match: 'any',
    setPriority: 'HIGH',
  },
] as const;

export const DEFAULT_AUTO_ACK_TEMPLATE = [
  'Thanks for contacting us. We received your message and opened support case {{caseToken}}.',
  '',
  'Please keep {{caseToken}} in the subject line of any replies so we can keep the conversation together.',
  '',
  '— {{eventName}} ({{queueName}})',
].join('\n');

const PRIORITY_RANK: Record<SupportCasePriorityName, number> = {
  LOW: 0,
  NORMAL: 1,
  HIGH: 2,
  URGENT: 3,
};

export function priorityRank(p: SupportCasePriorityName): number {
  return PRIORITY_RANK[p] ?? 1;
}

/**
 * #1601 Resolve a new case's INITIAL priority from its queue's
 * `defaultPriority` (SupportQueue.defaultPriority). Null/undefined —
 * no queue-level default configured — falls back to NORMAL. Pure; the
 * DB read lives in queues.ts:getNewCasePriorityForQueue. Never called
 * again after case creation: priority stays organizer-mutable afterward.
 */
export function applyQueueDefaultPriority(
  queueDefaultPriority: SupportCasePriorityName | null | undefined
): SupportCasePriorityName {
  return queueDefaultPriority ?? 'NORMAL';
}

function isPriorityName(value: unknown): value is SupportCasePriorityName {
  return (
    value === 'LOW' ||
    value === 'NORMAL' ||
    value === 'HIGH' ||
    value === 'URGENT'
  );
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseKeywordRule(raw: unknown): KeywordTriggerRule | null {
  const obj = asObject(raw);
  if (!obj) return null;
  const keywords = Array.isArray(obj.keywords)
    ? obj.keywords
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
        .filter(Boolean)
    : [];
  if (keywords.length === 0) return null;
  const match = obj.match === 'all' ? 'all' : 'any';
  const setPriority = isPriorityName(obj.setPriority)
    ? obj.setPriority
    : undefined;
  const targetQueueSlug =
    typeof obj.targetQueueSlug === 'string' && obj.targetQueueSlug.trim()
      ? obj.targetQueueSlug.trim().toLowerCase()
      : undefined;
  return {
    keywords,
    match,
    ...(setPriority ? { setPriority } : {}),
    ...(targetQueueSlug ? { targetQueueSlug } : {}),
  };
}

function parseQueueConfig(raw: unknown): SupportWorkflowQueueConfig {
  const obj = asObject(raw);
  if (!obj) return {};
  const out: SupportWorkflowQueueConfig = {};
  if (typeof obj.ownerEmail === 'string') {
    out.ownerEmail = obj.ownerEmail.trim().toLowerCase() || null;
  } else if (obj.ownerEmail === null) {
    out.ownerEmail = null;
  }
  if (typeof obj.autoAckEnabled === 'boolean') {
    out.autoAckEnabled = obj.autoAckEnabled;
  }
  if (typeof obj.csatEnabled === 'boolean') {
    out.csatEnabled = obj.csatEnabled;
  }
  if (typeof obj.autoAckTemplate === 'string') {
    out.autoAckTemplate = obj.autoAckTemplate;
  } else if (obj.autoAckTemplate === null) {
    out.autoAckTemplate = null;
  }
  if (typeof obj.idleNudgeDays === 'number' && Number.isFinite(obj.idleNudgeDays)) {
    out.idleNudgeDays = Math.max(0, Math.floor(obj.idleNudgeDays));
  }
  if (obj.idleAutoCloseDays === null) {
    out.idleAutoCloseDays = null;
  } else if (
    typeof obj.idleAutoCloseDays === 'number' &&
    Number.isFinite(obj.idleAutoCloseDays)
  ) {
    out.idleAutoCloseDays = Math.max(0, Math.floor(obj.idleAutoCloseDays));
  }
  if (Array.isArray(obj.keywordTriggers)) {
    out.keywordTriggers = obj.keywordTriggers
      .map(parseKeywordRule)
      .filter((r): r is KeywordTriggerRule => r != null);
  }
  return out;
}

/**
 * Parse raw EventIntegration.config (or any JSON) into a typed config.
 * Invalid shapes degrade to empty/defaults rather than throwing.
 */
export function parseSupportWorkflowsConfig(
  raw: unknown
): SupportWorkflowsConfig {
  const obj = asObject(raw);
  if (!obj) return {};
  const out: SupportWorkflowsConfig = {};
  if (typeof obj.enabled === 'boolean') out.enabled = obj.enabled;
  if (obj.defaults !== undefined) out.defaults = parseQueueConfig(obj.defaults);
  const queuesRaw = asObject(obj.queues);
  if (queuesRaw) {
    const queues: Record<string, SupportWorkflowQueueConfig> = {};
    for (const [slug, value] of Object.entries(queuesRaw)) {
      const key = slug.trim().toLowerCase();
      if (!key) continue;
      queues[key] = parseQueueConfig(value);
    }
    out.queues = queues;
  }
  return out;
}

export type ResolvedQueueWorkflowConfig = {
  enabled: boolean;
  ownerEmail: string | null;
  autoAckEnabled: boolean;
  autoAckTemplate: string;
  idleNudgeDays: number;
  idleAutoCloseDays: number | null;
  keywordTriggers: KeywordTriggerRule[];
  /** #893 — default false (opt-in per queue). */
  csatEnabled: boolean;
};

/**
 * Merge event-level config + per-queue override + built-in defaults.
 */
export function resolveQueueWorkflowConfig(input: {
  config: SupportWorkflowsConfig | null | undefined;
  queueSlug: string;
  /** Event.supportEmail fallback for owner notify. */
  eventSupportEmail?: string | null;
}): ResolvedQueueWorkflowConfig {
  const root = input.config ?? {};
  const enabled = root.enabled !== false;
  const defaults = root.defaults ?? {};
  const slug = input.queueSlug.trim().toLowerCase();
  const override = root.queues?.[slug] ?? {};

  const ownerEmail =
    (override.ownerEmail !== undefined
      ? override.ownerEmail
      : defaults.ownerEmail) ??
    (input.eventSupportEmail?.trim().toLowerCase() || null);

  const autoAckEnabled =
    override.autoAckEnabled ?? defaults.autoAckEnabled ?? true;

  const autoAckTemplate =
    (override.autoAckTemplate !== undefined
      ? override.autoAckTemplate
      : defaults.autoAckTemplate) || DEFAULT_AUTO_ACK_TEMPLATE;

  const idleNudgeDays =
    override.idleNudgeDays ??
    defaults.idleNudgeDays ??
    DEFAULT_IDLE_NUDGE_DAYS;

  const idleAutoCloseDays =
    override.idleAutoCloseDays !== undefined
      ? override.idleAutoCloseDays
      : defaults.idleAutoCloseDays !== undefined
        ? defaults.idleAutoCloseDays
        : DEFAULT_IDLE_AUTO_CLOSE_DAYS;

  const keywordTriggers =
    override.keywordTriggers ??
    defaults.keywordTriggers ??
    [...DEFAULT_KEYWORD_TRIGGERS];

  const csatEnabled =
    override.csatEnabled ?? defaults.csatEnabled ?? false;

  return {
    enabled,
    ownerEmail,
    autoAckEnabled,
    autoAckTemplate,
    idleNudgeDays,
    csatEnabled,
    idleAutoCloseDays:
      idleAutoCloseDays === 0 || idleAutoCloseDays == null
        ? null
        : idleAutoCloseDays,
    keywordTriggers,
  };
}

/**
 * Render an auto-ack template with case placeholders.
 */
export function renderAutoAckTemplate(
  template: string,
  vars: {
    caseNumber: number;
    eventName: string;
    queueName: string;
    subject?: string | null;
  }
): string {
  const caseToken = `[CASE-${vars.caseNumber}]`;
  return template
    .replaceAll('{{caseNumber}}', String(vars.caseNumber))
    .replaceAll('{{caseToken}}', caseToken)
    .replaceAll('{{eventName}}', vars.eventName)
    .replaceAll('{{queueName}}', vars.queueName)
    .replaceAll('{{subject}}', vars.subject?.trim() || '(no subject)');
}
