/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { CfpEditSignal } from '@/lib/cfp-edit-signal';
import { tzDateTimeWithZone } from '@/lib/format-time';

export function CfpEditNotice({ edit }: {
  edit?: (CfpEditSignal & { timezone: string }) | null;
}) {
  if (!edit) return null;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-gray-300">
      {edit.afterScore && (
        <span className="rounded-md border border-amber-600/60 bg-amber-950/50 px-2 py-1 font-medium text-amber-200">
          Edited after your score
        </span>
      )}
      <span>
        Speaker edited <time dateTime={edit.at}>{tzDateTimeWithZone(edit.at, edit.timezone)}</time>
      </span>
    </div>
  );
}
