/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export default function SponsorInvoiceIndicator({
  paid,
  invoiceSentDate,
}: {
  paid: boolean;
  invoiceSentDate: Date | string | null;
}) {
  return invoiceSentDate && !paid ? (
    <span className="rounded bg-amber-950 px-2 py-1 text-xs text-amber-200">
      Invoiced
    </span>
  ) : null;
}
