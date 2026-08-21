/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Tenant design contract (#1152).
 *
 * Renders the resolved visual identity of an organization or event as an
 * agent-readable DESIGN.md-format document: YAML frontmatter carrying the
 * tokens plus prose an agent can follow when styling a tenant surface
 * (speaker cards, emails, landing pages, social assets).
 *
 * Contract boundary (per the #1152 research packet):
 *   - Deterministic read-only PROJECTION of `resolveEventIdentity()` —
 *     never a second stored copy of branding truth. Values are computed at
 *     generation time from the stored branding via the resolver's
 *     documented cascade. The resolver is not yet consumed by every
 *     product renderer (public event pages read event-level columns only,
 *     and some visual templates substitute their own display font), so
 *     the rendered document carries an explicit fidelity note instead of
 *     claiming pixel equivalence.
 *   - Byte-stable: the same resolved identity always produces the exact
 *     same bytes (fixed key order, no timestamps, no random content), so
 *     agents can diff contracts reliably.
 *   - Provenance per token: `event` (organizer set it on this event),
 *     `organization` (inherited from the org default), or `fallback`
 *     (the ConferenceOS product default fell through).
 *   - Invalid values degrade to the documented product defaults and the
 *     degradation is named in the document rather than silently patched.
 *   - No secrets, no signed/expiring URLs, no write instructions.
 *
 * Pure — no Prisma, no I/O. The MCP surface in `mcp-design.ts` feeds it.
 */

import {
  IDENTITY_FALLBACKS,
  type IdentityTokenKey,
  type ResolvedEventIdentity,
} from './event-identity';
import { BUTTON_STYLES, THEME_FONTS, isValidHex } from './theme';

/**
 * Bump on any change to the frontmatter shape or field meanings, and record
 * the change in the version-history section of the rendered document.
 */
export const DESIGN_CONTRACT_VERSION = '1.0';

/** Fixed token order — part of the byte-stability guarantee. */
export const TOKEN_ORDER: readonly IdentityTokenKey[] = [
  'primaryColor',
  'accentColor',
  'darkBg',
  'font',
  'buttonStyle',
];

const COLOR_TOKENS: ReadonlySet<IdentityTokenKey> = new Set([
  'primaryColor',
  'accentColor',
  'darkBg',
]);

export type DesignContractScope = 'organization' | 'event';

export interface DesignContractSubject {
  scope: DesignContractScope;
  /** Display name of the organization (org scope) or the event's org. */
  organizationName: string | null;
  /** Event display name; required for event scope, ignored otherwise. */
  eventName?: string | null;
  /** Event slug; event scope only. */
  eventSlug?: string | null;
}

export interface SanitizedIdentity {
  identity: ResolvedEventIdentity;
  /** Tokens whose configured value was invalid and fell back to defaults. */
  degradedTokens: IdentityTokenKey[];
}

/**
 * Degrade invalid resolved values to the documented product defaults.
 * The resolver trusts stored strings; this is the contract's own floor so
 * a typo'd hex or a removed font key never reaches an agent as guidance.
 * A degraded token is re-labeled `fallback` (that is the value the reader
 * actually gets) and listed by name so the organizer can fix the source.
 */
export function sanitizeIdentityForContract(
  identity: ResolvedEventIdentity
): SanitizedIdentity {
  const out: ResolvedEventIdentity = {
    ...identity,
    sources: { ...identity.sources },
  };
  const degradedTokens: IdentityTokenKey[] = [];

  for (const key of TOKEN_ORDER) {
    const value = out[key];
    // Own-key checks only: `in` would accept inherited prototype names
    // ("toString", "constructor") as valid font/button keys.
    const invalid = COLOR_TOKENS.has(key)
      ? !isValidHex(value)
      : key === 'font'
        ? !Object.hasOwn(THEME_FONTS, value)
        : key === 'buttonStyle'
          ? !Object.hasOwn(BUTTON_STYLES, value)
          : false;
    if (invalid) {
      out[key] = IDENTITY_FALLBACKS[key];
      out.sources[key] = 'fallback';
      degradedTokens.push(key);
    }
  }

  return { identity: out, degradedTokens };
}

/**
 * Sanitize tenant-supplied display text for inline Markdown insertion.
 * Newlines and C0/C1/line-separator controls collapse to spaces, and ATX
 * hashes, HTML brackets, and fence markers are stripped, so a stored
 * organization/event name cannot introduce a new heading, list, HTML
 * block, or fenced directive in the contract an agent will follow.
 * Length-capped as further containment.
 */
function mdInlineText(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/#/g, '')
    .replace(/[<>]/g, '')
    .replace(/```/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function yamlString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    // Remaining C0 controls have no literal form in double-quoted YAML.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  return `"${escaped}"`;
}

/**
 * Render the DESIGN.md-format contract. Deterministic: equal inputs give
 * byte-equal output.
 */
export function buildDesignContract(
  subject: DesignContractSubject,
  resolved: ResolvedEventIdentity
): string {
  const { identity, degradedTokens } = sanitizeIdentityForContract(resolved);

  const subjectLabel =
    mdInlineText(
      subject.scope === 'event'
        ? (subject.eventName?.trim() || subject.eventSlug?.trim() || '')
        : (subject.organizationName?.trim() || '')
    ) || (subject.scope === 'event' ? 'event' : 'organization');

  const font = THEME_FONTS[identity.font];
  const button = BUTTON_STYLES[identity.buttonStyle];

  const frontmatterLines: string[] = [
    '---',
    `contract: conference-os-design`,
    `contractVersion: ${yamlString(DESIGN_CONTRACT_VERSION)}`,
    `scope: ${subject.scope}`,
    `organization: ${yamlString(subject.organizationName?.trim() || '')}`,
  ];
  if (subject.scope === 'event') {
    frontmatterLines.push(
      `event: ${yamlString(subject.eventName?.trim() || '')}`,
      `eventSlug: ${yamlString(subject.eventSlug?.trim() || '')}`
    );
  }
  frontmatterLines.push('tokens:');
  for (const key of TOKEN_ORDER) {
    frontmatterLines.push(
      `  ${key}:`,
      `    value: ${yamlString(identity[key])}`,
      `    source: ${identity.sources[key]}`
    );
  }
  frontmatterLines.push(
    `degradedTokens: [${degradedTokens.join(', ')}]`,
    '---'
  );

  const provenanceRows = TOKEN_ORDER.map((key) => {
    const source = identity.sources[key];
    const label =
      source === 'event'
        ? 'set on this event'
        : source === 'organization'
          ? 'inherited from the organization default'
          : 'ConferenceOS product default (nothing configured)';
    return `| \`${key}\` | \`${identity[key]}\` | ${source} — ${label} |`;
  }).join('\n');

  const degradedSection =
    degradedTokens.length > 0
      ? `\n> **Degraded values:** the configured ${degradedTokens
          .map((t) => `\`${t}\``)
          .join(', ')} ${
          degradedTokens.length === 1 ? 'value was' : 'values were'
        } invalid and ${
          degradedTokens.length === 1 ? 'has' : 'have'
        } been replaced by the documented product default above. Fix the source value in the organizer branding settings.\n`
      : '';

  return `${frontmatterLines.join('\n')}

# Design contract — ${subjectLabel}

This document is a **read-only projection** of the ${
    subject.scope === 'event' ? "event's" : "organization's"
  } resolved visual identity, computed live from the stored branding via
the documented cascade (event → organization → product fallback). Do not
treat it as an editable source: values change only through the organizer
branding settings, and a fresh contract must be fetched after any
branding edit.

> **Fidelity note:** this contract expresses the tenant's declared
> branding under the cascade above — it is not a pixel-accurate record
> of any one page. Today's public event pages read event-level branding
> only (organization defaults are not yet applied there), and some
> visual templates substitute their own display font when the organizer
> has not set one, so a token whose source is \`organization\` or
> \`fallback\` may differ from what a given page currently renders.

## Tokens

| Token | Value | Provenance |
| --- | --- | --- |
${provenanceRows}
${degradedSection}
- **primaryColor** — the brand's dominant color. Use for primary buttons,
  links, and emphasis.
- **accentColor** — secondary highlight. Use sparingly: badges, hover
  states, callouts. Never body text on light backgrounds without checking
  contrast.
- **darkBg** — the dark surface color for hero/banner areas. Light text on
  this background; verify WCAG AA contrast for any text you place on it.
- **font** — key \`${identity.font}\`${font ? ` (${font.label}; CSS family: ${font.family})` : ''}.${
    font?.googleCss ? ` Load via Google Fonts: ${font.googleCss}` : ''
  }
- **buttonStyle** — key \`${identity.buttonStyle}\`${
    button
      ? ` (${button.label}; border-radius: ${button.radius ?? '9999px (pill)'})`
      : ''
  }.

## Cascade and provenance

Each token resolves through a three-step cascade: a value set on the event
wins, else the organization default, else the ConferenceOS product
fallback. The \`source\` field above tells you which layer supplied each
value, so you can distinguish what an organizer deliberately chose from
what merely fell through. A token whose source is \`fallback\` is **not**
tenant branding — it is the product's own Launchpad default, and a surface
styled for this tenant should treat it as "no brand preference expressed".

## Rules for agents

- Style tenant surfaces from **this** contract, never from the ConferenceOS
  product brand, except where a token's source is \`fallback\` (then the
  two coincide by construction).
- This contract contains every field it defines; do not invent tokens
  (spacing scales, secondary palettes, imagery styles) that are absent —
  ask the organizer instead.
- The contract is read-only. There is no supported write path for agents
  to change identity tokens; the organizer UI is the only writer.
- Output is byte-stable for a given identity: cache-bust by re-fetching,
  and diff two fetches to detect branding changes.

## Version history

- \`1.0\` — initial contract: five identity tokens with per-token cascade
  provenance and degraded-value reporting.
`;
}
