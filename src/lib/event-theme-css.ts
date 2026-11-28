/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  identityInputFromRecord,
  resolveEventIdentity,
  type IdentityTokenKey,
  type ResolvedEventIdentity,
} from '@/lib/event-identity';
import { buildThemeCss } from '@/lib/theme';

/** The prefixed theme columns, as they appear on both the Event and the
 *  Organization Prisma rows. Matches `identityInputFromRecord`'s input. */
type ThemeRecord = Parameters<typeof identityInputFromRecord>[0];

export interface ResolvedEventTheme {
  /**
   * Build scoped CSS from resolved event, organization, and product identity. This lets organization
   * defaults reach events without copying values into raw Event columns.
   */
  css: string;
  /** The resolved font key (`THEME_FONTS` key). The layout uses it both to load
   *  the Google Font stylesheet and to decide template display-font behaviour,
   *  so those honour an inherited org font too. */
  fontKey: string;
  /** Full resolved identity + provenance, for callers that need `sources`. */
  identity: ResolvedEventIdentity;
}

/**
 * Resolve effective identity and render theme CSS together so layouts and design contracts use one
 * cascade. Accept plain records to keep the helper pure and testable without a database.
 */
export function resolveEventThemeCss(
  organization?: ThemeRecord,
  event?: ThemeRecord
): ResolvedEventTheme {
  const identity = resolveEventIdentity(
    identityInputFromRecord(organization),
    identityInputFromRecord(event)
  );

  // Emit scoped tokens only for configured event or organization values, preserving the global
  // palette for unbranded events because reshading the launchpad #ef8b39 accent differs from global
  // --color-rocket-500 #ec7723. Still return the resolved fontKey, including geist fallback, for
  // stylesheet and template font decisions.
  const configured = (key: IdentityTokenKey): string | null =>
    identity.sources[key] === 'fallback' ? null : identity[key];

  const css = buildThemeCss({
    themePrimaryColor: configured('primaryColor'),
    themeAccentColor: configured('accentColor'),
    themeDarkBg: configured('darkBg'),
    themeFont: configured('font'),
    themeButtonStyle: configured('buttonStyle'),
  });

  return { css, fontKey: identity.font, identity };
}
