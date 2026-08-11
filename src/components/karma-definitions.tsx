'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { FieldHelp } from '@/components/field-help';
import {
  formatKarmaActivityHelpHint,
  karmaActivityFieldHelpKey,
} from '@/lib/karma-display';

export type KarmaDefinitionItem = {
  key: string;
  label: string;
  points: number;
  description?: string | null;
};

export type KarmaDefinitionsProps = {
  activities: ReadonlyArray<KarmaDefinitionItem>;
  /** Optional heading override (default: How to earn karma). */
  heading?: string;
  className?: string;
};

/**
 * Accessible list of karma activities with FieldHelp popovers.
 * Copy is passed from the DB catalog at the call site so points cannot drift
 * from the amounts `awardKarma` snapshots.
 */
export function KarmaDefinitions({
  activities,
  heading = 'How to earn karma',
  className,
}: KarmaDefinitionsProps) {
  if (activities.length === 0) return null;

  return (
    <div className={className}>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-700">
        {heading}
      </h3>
      <ul className="mt-2 space-y-1.5">
        {activities.map((activity) => {
          const fieldKey = karmaActivityFieldHelpKey(activity.key);
          const hint = formatKarmaActivityHelpHint(activity);
          return (
            <li
              key={activity.key}
              className="flex flex-wrap items-center gap-1.5 text-sm text-gray-800"
              data-karma-activity={activity.key}
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                {activity.label}
                <FieldHelp
                  fieldKey={fieldKey}
                  label={activity.label}
                  hint={hint}
                />
              </span>
              <span className="tabular-nums text-gray-600">
                {activity.points} pt{activity.points === 1 ? '' : 's'}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
