/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure display helpers for karma catalog copy. Kept free of Prisma/server
 * imports so client components can format FieldHelp hints from the same
 * points/label/description the award path uses.
 */

export type KarmaActivityHelpSource = {
  key?: string;
  label: string;
  points: number;
  description?: string | null;
};

/**
 * FieldHelp hint text: "Label: N points. Description"
 * Callers must pass catalog points so UI cannot drift from awarded amounts.
 */
export function formatKarmaActivityHelpHint(
  activity: KarmaActivityHelpSource
): string {
  const pts = Number.isFinite(activity.points) ? activity.points : 0;
  const pointWord = pts === 1 ? 'point' : 'points';
  const base = `${activity.label}: ${pts} ${pointWord}.`;
  const desc = activity.description?.trim();
  return desc ? `${base} ${desc}` : base;
}

/** Stable FieldHelp registry-style key for a karma activity. */
export function karmaActivityFieldHelpKey(activityKey: string): string {
  return `karma.${activityKey.trim()}`;
}
