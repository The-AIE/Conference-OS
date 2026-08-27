/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  identityInputFromRecord,
  resolveEventIdentity,
  type ResolvedEventIdentity,
} from '@/lib/event-identity';
import { buildThemeCss } from '@/lib/theme';

/** The prefixed theme columns, as they appear on both the Event and the
 *  Organization Prisma rows. Matches `identityInputFromRecord`'s input. */
type ThemeRecord = Parameters<typeof identityInputFromRecord>[0];

export interface ResolvedEventTheme {
  /**
   * Scoped theme CSS built from the RESOLVED identity — the
   * event → organization → ConferenceOS-fallback cascade (#1049), not the raw
   * Event columns. This is the fix for #1451: before, the public event layout
   * called `buildThemeCss(event)` on the Event row alone, so an org-level brand
   * (colour/font set in organization settings) never reached public event pages
   * unless it was copied onto the event. Resolving first means org defaults
   * apply wherever the event does not override.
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
 * Resolve an event's effective theme and render its CSS in one place, so the
 * layout (and any other theme consumer) reads the same cascade the design
 * contract projects — never a second, forked implementation (#1451).
 *
 * Pure: takes plain records rather than Prisma models so it is unit-testable
 * without a database.
 */
export function resolveEventThemeCss(
  organization?: ThemeRecord,
  event?: ThemeRecord
): ResolvedEventTheme {
  const identity = resolveEventIdentity(
    identityInputFromRecord(organization),
    identityInputFromRecord(event)
  );

  const css = buildThemeCss({
    themePrimaryColor: identity.primaryColor,
    themeAccentColor: identity.accentColor,
    themeDarkBg: identity.darkBg,
    themeFont: identity.font,
    themeButtonStyle: identity.buttonStyle,
  });

  return { css, fontKey: identity.font, identity };
}
