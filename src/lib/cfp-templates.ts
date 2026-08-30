/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const CFP_TEMPLATE_SUBJECT_MAX = 200;
export const CFP_TEMPLATE_BODY_MAX = 20_000;
export const CFP_TEMPLATE_SETTING_MAX = 1_000;

export type CfpCommunicationSettingsInput = {
  receivedSubject: string;
  receivedBody: string;
  acceptedSubject: string;
  acceptedBody: string;
  declinedSubject: string;
  declinedBody: string;
  reviewWindowText: string;
  decisionDateText: string;
  acceptedNextStepsText: string;
};

export type CfpTemplateMergeValues = {
  firstName: string;
  eventName: string;
  talkTitle: string;
  talkFormat: string;
  talkLevel: string;
  reviewWindow: string;
  decisionDate: string;
  statusUrl: string;
  nextSteps: string;
};

export type CfpTemplateKind = 'received' | 'accepted' | 'declined';

const INPUT_KEYS = [
  'receivedSubject',
  'receivedBody',
  'acceptedSubject',
  'acceptedBody',
  'declinedSubject',
  'declinedBody',
  'reviewWindowText',
  'decisionDateText',
  'acceptedNextStepsText',
] as const satisfies readonly (keyof CfpCommunicationSettingsInput)[];

export const CFP_TEMPLATE_TOKENS = [
  'firstName',
  'eventName',
  'talkTitle',
  'talkFormat',
  'talkLevel',
  'reviewWindow',
  'decisionDate',
  'statusUrl',
  'nextSteps',
] as const satisfies readonly (keyof CfpTemplateMergeValues)[];

const TOKEN_SET = new Set<string>(CFP_TEMPLATE_TOKENS);
const TOKEN_PATTERN = /\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g;

const REQUIRED_BODY_TOKENS: Record<CfpTemplateKind, readonly string[]> = {
  received: [
    'firstName',
    'eventName',
    'talkTitle',
    'talkFormat',
    'reviewWindow',
    'decisionDate',
    'statusUrl',
  ],
  accepted: [
    'firstName',
    'eventName',
    'talkTitle',
    'talkFormat',
    'nextSteps',
  ],
  declined: ['firstName', 'eventName', 'talkTitle'],
};

export const DEFAULT_CFP_COMMUNICATION_SETTINGS: CfpCommunicationSettingsInput = {
  receivedSubject: 'We received your proposal for {{eventName}}',
  receivedBody:
    'Hi {{firstName}},\n\nWe received “{{talkTitle}}” as a {{talkFormat}} proposal for {{eventName}}.\n\nReview window: {{reviewWindow}}\nDecision date: {{decisionDate}}\nCheck your status: {{statusUrl}}\n\nThank you for sharing your work with us.\n\nThe {{eventName}} team',
  acceptedSubject: 'Your {{talkFormat}} was accepted for {{eventName}}',
  acceptedBody:
    'Hi {{firstName}},\n\nWe are delighted to accept “{{talkTitle}}” as a {{talkFormat}} at {{eventName}}.\n\n{{nextSteps}}\n\nThe {{eventName}} team',
  declinedSubject: 'An update on your {{eventName}} proposal',
  declinedBody:
    'Hi {{firstName}},\n\nThank you for submitting “{{talkTitle}}” to {{eventName}}. We received more strong proposals than we could accept and will not be moving this one forward.\n\nWe appreciate the time and thought you put into the proposal.\n\nThe {{eventName}} team',
  reviewWindowText: '2–3 weeks',
  decisionDateText: 'within 3 weeks after the CFP closes',
  acceptedNextStepsText:
    'Next steps: sign in to the speaker portal to review your profile and session checklist. The organizer will follow up with scheduling and logistics.',
};

function normalizeTemplateText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

function tokenNames(value: string): string[] {
  return [...value.matchAll(TOKEN_PATTERN)].map((match) => match[1]!);
}

function validateTemplate(
  kind: CfpTemplateKind,
  subject: string,
  body: string
): string | null {
  if (!subject || !body) return `${kind} subject and body are required`;
  if (subject.length > CFP_TEMPLATE_SUBJECT_MAX) {
    return `${kind} subject must be ${CFP_TEMPLATE_SUBJECT_MAX} characters or fewer`;
  }
  if (body.length > CFP_TEMPLATE_BODY_MAX) {
    return `${kind} body must be ${CFP_TEMPLATE_BODY_MAX} characters or fewer`;
  }
  if (!subject.includes('{{eventName}}')) {
    return `${kind} subject must include {{eventName}}`;
  }

  const combined = `${subject}\n${body}`;
  const withoutValidTokens = combined.replace(TOKEN_PATTERN, '');
  if (withoutValidTokens.includes('{{') || withoutValidTokens.includes('}}')) {
    return `${kind} template contains a malformed merge field`;
  }
  const unknown = tokenNames(combined).find((token) => !TOKEN_SET.has(token));
  if (unknown) return `${kind} template uses unsupported merge field {{${unknown}}}`;

  const missing = REQUIRED_BODY_TOKENS[kind].find(
    (token) => !body.includes(`{{${token}}}`)
  );
  if (missing) return `${kind} body must include {{${missing}}}`;
  return null;
}

export function parseCfpCommunicationSettingsInput(
  input: unknown
):
  | { ok: true; value: CfpCommunicationSettingsInput }
  | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Communication settings are required' };
  }
  const source = input as Record<string, unknown>;
  const value = {} as CfpCommunicationSettingsInput;
  for (const key of INPUT_KEYS) {
    if (typeof source[key] !== 'string') {
      return { ok: false, error: `${key} must be text` };
    }
    value[key] = normalizeTemplateText(source[key]);
  }

  for (const key of [
    'reviewWindowText',
    'decisionDateText',
    'acceptedNextStepsText',
  ] as const) {
    if (!value[key]) return { ok: false, error: `${key} is required` };
    if (value[key].length > CFP_TEMPLATE_SETTING_MAX) {
      return {
        ok: false,
        error: `${key} must be ${CFP_TEMPLATE_SETTING_MAX} characters or fewer`,
      };
    }
  }

  for (const kind of ['received', 'accepted', 'declined'] as const) {
    const error = validateTemplate(
      kind,
      value[`${kind}Subject`],
      value[`${kind}Body`]
    );
    if (error) return { ok: false, error };
  }
  return { ok: true, value };
}

export function renderCfpTemplate(
  template: string,
  values: CfpTemplateMergeValues
): string {
  return template.replace(TOKEN_PATTERN, (_match, token: string) => {
    if (!TOKEN_SET.has(token)) return '';
    return values[token as keyof CfpTemplateMergeValues];
  });
}

export function formatTalkFormatLabel(format: string): string {
  switch (format) {
    case 'KEYNOTE':
      return 'keynote';
    case 'SESSION':
      return 'breakout session';
    case 'WORKSHOP':
      return 'workshop';
    case 'LIGHTNING':
      return 'lightning talk';
    case 'PANEL':
      return 'panel';
    default:
      return 'session';
  }
}

export function formatTalkLevelLabel(level: string): string {
  return level
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
