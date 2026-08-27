/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { THEME_PRESETS, isValidIdentityToken } from '@/lib/theme';

/**
 * Resolved visual identity for an event (#1049).
 *
 * One organization runs many events, and every event needs the same brand
 * unless it deliberately differs. Before this, `Event.theme*` was the only
 * home for a palette, so each new event re-entered its identity by hand and
 * two events by the same organization drifted apart with nothing to catch it.
 *
 * Resolution is a three-step cascade, per token:
 *
 *   Event.theme*  ??  Organization.theme*  ??  ConferenceOS fallback
 *
 * Null (and blank, and present-but-invalid) means inherit. A configured
 * value that fails `isValidIdentityToken` is treated as absent for
 * selection, recorded on `invalidLevels`, and does not shadow a valid
 * value beneath it. That makes consistency the default and divergence
 * the thing an organizer has to ask for.
 *
 * This mirrors `resolvePublicHeaderLogo` (#834), which already cascades
 * event logo → org logo → product mark for exactly the same reason: so the
 * two never drift. Speaker cards, and anything else that renders event brand,
 * read the resolved token set from here and never a raw `Event` column —
 * so there is one place to change the cascade.
 */

/** Fallbacks.
 *
 *  Derived from the `launchpad` THEME_PRESET rather than hand-copied, because
 *  that preset is already documented as "the ConferenceOS default". Copying
 *  its values here would create a second competing default — precisely the
 *  drift this module exists to prevent. If the preset changes, this follows.
 */
const LAUNCHPAD = THEME_PRESETS.find((p) => p.id === 'launchpad');

if (!LAUNCHPAD) {
  // A build-time invariant: the cascade has no floor without it.
  throw new Error('event-identity: the "launchpad" theme preset is missing.');
}

export const IDENTITY_FALLBACKS = {
  primaryColor: LAUNCHPAD.themePrimaryColor,
  accentColor: LAUNCHPAD.themeAccentColor,
  darkBg: LAUNCHPAD.themeDarkBg,
  font: LAUNCHPAD.themeFont,
  /** Must be a key of BUTTON_STYLES — a style the theme system cannot apply
   *  is worse than no style at all. */
  buttonStyle: LAUNCHPAD.themeButtonStyle,
} as const;

export type IdentityTokenKey = keyof typeof IDENTITY_FALLBACKS;

export interface EventIdentityInput {
  primaryColor?: string | null;
  accentColor?: string | null;
  darkBg?: string | null;
  font?: string | null;
  buttonStyle?: string | null;
}

export interface ResolvedEventIdentity {
  primaryColor: string;
  accentColor: string;
  darkBg: string;
  font: string;
  buttonStyle: string;
  /** Which layer supplied each token. Surfaced in the organizer UI so it is
   *  obvious whether a value is inherited or overridden — an organizer
   *  editing a colour should know whether they are about to break the set. */
  sources: Record<IdentityTokenKey, 'event' | 'organization' | 'fallback'>;
  /** For each token, the cascade levels whose configured value was present
   *  but invalid, in cascade order — empty/absent when nothing was skipped.
   *  This is what lets a consumer (the design contract) name the invalid
   *  level without re-deriving it from the (now always-valid) resolved
   *  value. */
  invalidLevels: Partial<Record<IdentityTokenKey, Array<'event' | 'organization'>>>;
}

/** Treats "", "   " and null alike — an empty theme field is not an override.
 *  Same rule `resolvePublicHeaderLogo` applies to logo strings. */
function nonBlank(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolve one event's identity. Pure — takes plain shapes rather than Prisma
 * models so it is callable from a server component, a script, or a test
 * without a database.
 *
 * Both arguments are optional: an event with no organization, or an
 * organization with nothing configured, resolves entirely to fallbacks
 * rather than throwing.
 */
export function resolveEventIdentity(
  organization?: EventIdentityInput | null,
  event?: EventIdentityInput | null
): ResolvedEventIdentity {
  const sources = {} as Record<IdentityTokenKey, 'event' | 'organization' | 'fallback'>;
  const invalidLevels: Partial<
    Record<IdentityTokenKey, Array<'event' | 'organization'>>
  > = {};

  function pick(key: IdentityTokenKey): string {
    const skipped: Array<'event' | 'organization'> = [];

    const fromEvent = nonBlank(event?.[key]);
    if (fromEvent !== null) {
      if (isValidIdentityToken(key, fromEvent)) {
        sources[key] = 'event';
        return fromEvent;
      }
      skipped.push('event');
    }

    const fromOrg = nonBlank(organization?.[key]);
    if (fromOrg !== null) {
      if (isValidIdentityToken(key, fromOrg)) {
        sources[key] = 'organization';
        if (skipped.length > 0) invalidLevels[key] = skipped;
        return fromOrg;
      }
      skipped.push('organization');
    }

    sources[key] = 'fallback';
    if (skipped.length > 0) invalidLevels[key] = skipped;
    return IDENTITY_FALLBACKS[key];
  }

  return {
    primaryColor: pick('primaryColor'),
    accentColor: pick('accentColor'),
    darkBg: pick('darkBg'),
    font: pick('font'),
    buttonStyle: pick('buttonStyle'),
    sources,
    invalidLevels,
  };
}

/**
 * Adapter for the Prisma column names, which are prefixed (`themeDarkBg`)
 * while the resolver's tokens are not (`darkBg`). Keeping the mapping in one
 * place means callers never hand-map, and a future column rename touches
 * this function only.
 */
export function identityInputFromRecord(
  record?: {
    themePrimaryColor?: string | null;
    themeAccentColor?: string | null;
    themeDarkBg?: string | null;
    themeFont?: string | null;
    themeButtonStyle?: string | null;
  } | null
): EventIdentityInput | null {
  if (!record) return null;
  return {
    primaryColor: record.themePrimaryColor ?? null,
    accentColor: record.themeAccentColor ?? null,
    darkBg: record.themeDarkBg ?? null,
    font: record.themeFont ?? null,
    buttonStyle: record.themeButtonStyle ?? null,
  };
}

/** True when every token came from the fallback layer — i.e. neither the
 *  event nor its organization has configured anything. The organizer UI uses
 *  this to prompt for a brand setup rather than silently shipping defaults. */
export function isUnbranded(identity: ResolvedEventIdentity): boolean {
  return Object.values(identity.sources).every((s) => s === 'fallback');
}
