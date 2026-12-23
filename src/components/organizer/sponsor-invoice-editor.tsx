"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toDateInputValue } from "@/lib/optional-date";
import { toDateTimeLocalValue } from "@/lib/format-time";
import { useSyncedState } from "@/lib/hooks/use-synced-state";
import { ErrorBanner } from "@/components/ui/error-banner";
import { saveSponsorInvoiceAction } from "@/app/(admin)/organizer/events/[slug]/sponsorship/invoice-actions";
const subscribe = () => () => {};
const browserToday = () => toDateTimeLocalValue(new Date()).slice(0, 10);
const serverToday = () => "";

export default function SponsorInvoiceEditor({
  eventId,
  slug,
  eventSponsorId,
  invoiceSentDate,
  invoiceReference,
  readOnly = false,
}: {
  eventId: string;
  slug: string;
  eventSponsorId: string;
  invoiceSentDate: Date | string | null;
  invoiceReference: string | null;
  readOnly?: boolean;
}) {
  const today = useSyncExternalStore(subscribe, browserToday, serverToday);
  const savedDate = toDateInputValue(invoiceSentDate);
  const [date, setDate] = useSyncedState(savedDate || today, eventSponsorId);
  const [reference, setReference] = useSyncedState(
    invoiceReference ?? "",
    eventSponsorId,
  );
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const save = (clear: boolean) =>
    startTransition(async () => {
      setError(null);
      setStatus("");
      try {
        const result = await saveSponsorInvoiceAction(
          eventId,
          slug,
          eventSponsorId,
          clear
            ? { invoiceSentDate: null, invoiceReference: null }
            : { invoiceSentDate: date, invoiceReference: reference },
        );
        if (!result.success) {
          setError(result.error ?? "Unable to save invoice tracking.");
          return;
        }
        if (clear) {
          setDate(today);
          setReference("");
        }
        setStatus(
          clear ? "Invoice tracking cleared." : "Invoice tracking saved.",
        );
        router.refresh();
      } catch {
        setError("Unable to save invoice tracking.");
      }
    });
  const inputClass =
    "w-full rounded border border-gray-600 bg-gray-900 p-2 text-white [color-scheme:dark]";
  return (
    <section
      className="my-4 space-y-3 rounded-lg border border-gray-700 p-4"
      aria-label="Invoice sent"
    >
      <h2 className="font-semibold">Invoice sent</h2>
      <p className="text-sm text-gray-400">
        Records an invoice you sent outside ConferenceOS. Does not send an
        invoice or change payment status.
      </p>
      {readOnly ? (
        <p>
          {savedDate || "No invoice sent date recorded."}
          {invoiceReference ? ` · ${invoiceReference}` : ""}
        </p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`invoice-date-${eventSponsorId}`}>
                Invoice sent date
              </label>
              <input
                id={`invoice-date-${eventSponsorId}`}
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                disabled={pending}
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor={`invoice-reference-${eventSponsorId}`}>
                Invoice reference (optional, up to 120 characters)
              </label>
              <input
                id={`invoice-reference-${eventSponsorId}`}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                disabled={pending}
                className={inputClass}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={pending || !date}
              onClick={() => save(false)}
              className="min-h-11 rounded bg-blue-600 px-3 disabled:opacity-50"
            >
              Save invoice tracking
            </button>
            <button
              type="button"
              disabled={pending || !savedDate}
              onClick={() => save(true)}
              className="min-h-11 rounded border border-gray-600 px-3 disabled:opacity-50"
            >
              Clear invoice tracking
            </button>
          </div>
          <ErrorBanner error={error} />
          <p role="status">{status}</p>
        </>
      )}
    </section>
  );
}
