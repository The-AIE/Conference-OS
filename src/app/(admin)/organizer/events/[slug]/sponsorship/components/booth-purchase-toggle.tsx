'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { setBoothPurchaseAccessAction } from "../booth-access-action";
import type { RunFn } from "./_shared";

type Props = {
  slug: string;
  eventSponsorId: string;
  purchase: { id: string; addOn: { name: string } };
  enabled: boolean;
  disabled: boolean;
  run: RunFn;
};

export function BoothPurchaseToggle({ slug, eventSponsorId, purchase, enabled, disabled, run }: Props) {
  return (
    <label className="flex items-center gap-2 text-sm text-gray-200">
      <input
        type="checkbox"
        aria-label={`Booth access for ${purchase.addOn.name}`}
        checked={enabled}
        disabled={disabled}
        onChange={e => {
          const grant = e.target.checked;
          run(() => setBoothPurchaseAccessAction(slug, eventSponsorId, purchase.id, grant));
        }}
      />
      Booth access
    </label>
  );
}
