/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";

import { UNPAID_ORDER_HOLD_NOTICE, CANCELLED_GROUP_PAYMENT_NOTICE } from "@/lib/ticketing/inventory-policy";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createGroupOrder, updateGroupSeat } from "./actions";
import { utmTouchFromSearchParams } from "@/lib/marketing-attribution";
import { formatCentsUsd } from "@/lib/ticket-price";
import {
  StripeTestCardHelp,
  StripeTestModeBanner,
} from "@/components/stripe-test-mode";
import { formatTicketRefundTransferDeadline } from "@/lib/ticket-refund-deadline";

type EventData = {
  id: string;
  slug: string;
  name: string;
  startDate: Date | string;
  timezone: string;
  ticketSaleOpen: boolean;
  ticketTypes: Array<{
    id: string;
    name: string;
    description: string | null;
    price: number;
  }>;
};
type OrderData = {
  accessToken: string;
  purchaserEmail: string;
  quantity: number;
  amountCents: number;
  paymentMethod: "STRIPE" | "INVOICE";
  paymentStatus: string;
  status: string;
  claimExpiresAt: string;
  ticketType: { name: string };
  ticketOrder: { invoice: { accessToken: string } | null } | null;
  seats: Array<{
    id: string;
    claimToken: string;
    inviteEmail: string | null;
    claimedAt: string | null;
    revokedAt: string | null;
    registration: { firstName: string; lastName: string; email: string } | null;
  }>;
};

export default function GroupRegistrationClient({
  event,
  groupOrder,
  termsDocumentUpdatedAt = "template",
}: {
  event: EventData;
  groupOrder: OrderData | null;
  /**
   * Carry the loaded TERMS version as the published updatedAt ISO value or template for the
   * repository fallback. Require acceptance only on the purchase form; the manage-seats view omits
   * the checkbox.
   */
  termsDocumentUpdatedAt?: string;
}) {
  const router = useRouter();
  const refundDeadlineLabel = formatTicketRefundTransferDeadline(
    event.startDate,
    event.timezone
  );
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [requestKey] = useState(() => crypto.randomUUID());
  const [inviteEmails, setInviteEmails] = useState<Record<string, string>>({});
  /** Leave Terms of Service acceptance unchecked until the buyer explicitly accepts. */
  const [termsAccepted, setTermsAccepted] = useState(false);

  if (groupOrder) {
    const claimed = groupOrder.seats.filter((seat) => seat.claimedAt).length;
    return (
      <main className="mx-auto max-w-4xl px-4 py-12 text-gray-900">
        <StripeTestModeBanner />
        <h1 className="text-3xl font-bold">Manage group seats</h1>
        {/* Leaving the capability must restore every persistent layout in one document request. */}
        <a href={`/events/${event.slug}/schedule`} referrerPolicy="no-referrer" className="underline">View Schedule</a>
        <p className="mt-2">
          {groupOrder.ticketType.name} · {claimed}/{groupOrder.quantity} claimed
          · {formatCentsUsd(groupOrder.amountCents)} ·{" "}
          {groupOrder.status === "CANCELLED" ? "cancelled" : groupOrder.paymentStatus.toLowerCase()}
        </p>
        {groupOrder.status === "CANCELLED" && (
          <p role="status" className="mt-3 text-sm text-gray-700">{CANCELLED_GROUP_PAYMENT_NOTICE}</p>
        )}
        {groupOrder.amountCents > 0 && (
          <p className="mt-1 text-sm text-gray-500">
            Applicable tax calculated at checkout.
          </p>
        )}
        <p className="mt-1 text-sm text-gray-600">
          Claims close {new Date(groupOrder.claimExpiresAt).toLocaleString()}.
        </p>
        <p className="mt-1 text-sm text-gray-500">
          See our{" "}
          <Link href="/refunds" className="underline hover:text-gray-800">
            refund policy
          </Link>
          {refundDeadlineLabel
            ? ` (refunds and transfers through ${refundDeadlineLabel})`
            : ""}
          .
        </p>
        {groupOrder.ticketOrder?.invoice && (
          <a
            className="mt-3 inline-block text-blue-700 underline"
            href={`/api/invoices/${groupOrder.ticketOrder.invoice.accessToken}/pdf`}
          >
            Download invoice
          </a>
        )}
        {groupOrder.paymentMethod === "STRIPE" &&
          groupOrder.paymentStatus === "PENDING" && groupOrder.status === "PENDING" && (
            <>
              <a
                className="mt-3 ml-4 inline-block rounded bg-blue-600 px-4 py-2 text-white"
                href={`/api/checkout/group?order=${groupOrder.accessToken}&eventSlug=${event.slug}`}
              >
                Pay group order
              </a>
              <div className="mt-4">
                <StripeTestCardHelp />
              </div>
            </>
          )}
        <div className="mt-8 space-y-3">
          {groupOrder.seats.map((seat, index) => (
            <div
              key={seat.id}
              className="rounded border border-gray-200 bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <strong>Seat {index + 1}</strong>
                  <p className="text-sm text-gray-600">
                    {seat.claimedAt
                      ? `${seat.registration?.firstName} ${seat.registration?.lastName} · ${seat.registration?.email}`
                      : seat.revokedAt
                        ? "Revoked"
                        : seat.inviteEmail || "Unclaimed"}
                  </p>
                </div>
                {!seat.claimedAt && (
                  <div className="flex flex-wrap gap-2">
                    <input
                      aria-label={`Invite email for seat ${index + 1}`}
                      type="email"
                      value={inviteEmails[seat.id] ?? seat.inviteEmail ?? ""}
                      onChange={(e) =>
                        setInviteEmails({
                          ...inviteEmails,
                          [seat.id]: e.target.value,
                        })
                      }
                      className="rounded border px-3 py-2"
                      placeholder="colleague@example.com"
                    />
                    {!seat.revokedAt && (
                      <button
                        className="rounded bg-blue-600 px-3 py-2 text-white"
                        onClick={async () => {
                          setLoading(true);
                          const result = await updateGroupSeat(
                            groupOrder.accessToken,
                            seat.id,
                            "resend",
                            inviteEmails[seat.id] ?? seat.inviteEmail ?? "",
                          );
                          setError(result.error ?? "");
                          setLoading(false);
                          router.refresh();
                        }}
                        disabled={loading || groupOrder.status !== "ACTIVE"}
                      >
                        Send link
                      </button>
                    )}
                    <button
                      className="rounded border px-3 py-2"
                      onClick={async () => {
                        setLoading(true);
                        await updateGroupSeat(
                          groupOrder.accessToken,
                          seat.id,
                          seat.revokedAt ? "restore" : "revoke",
                        );
                        setLoading(false);
                        router.refresh();
                      }}
                      disabled={loading}
                    >
                      {seat.revokedAt ? "Restore" : "Revoke"}
                    </button>
                  </div>
                )}
              </div>
              {!seat.claimedAt && !seat.revokedAt && (
                <a
                  className="mt-2 block break-all text-xs text-blue-700 underline"
                  href={`/events/${event.slug}/register/group/claim/${seat.claimToken}`}
                >
                  Claim link
                </a>
              )}
            </div>
          ))}
        </div>
        {error && (
          <p role="alert" className="mt-4 text-red-700">
            {error}
          </p>
        )}
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl px-4 py-12 text-gray-900">
      <StripeTestModeBanner />
      <h1 className="text-3xl font-bold">Group registration — {event.name}</h1>
      <p className="mt-2 text-gray-600">
        Buy 2–100 seats in one card payment or invoice, then invite each
        attendee.
      </p>
      <StripeTestCardHelp />
      <p className="text-sm text-gray-600">{UNPAID_ORDER_HOLD_NOTICE}</p>
      <form
        className="mt-8 space-y-4 rounded border bg-white p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setLoading(true);
          setError("");
          if (!termsAccepted) {
            setError("You must accept the Terms of Service to register");
            setLoading(false);
            return;
          }
          const form = new FormData(e.currentTarget);
          const result = await createGroupOrder({
            requestKey,
            eventId: event.id,
            eventSlug: event.slug,
            ticketTypeId: String(form.get("ticketTypeId")),
            purchaserFirstName: String(form.get("firstName")),
            purchaserLastName: String(form.get("lastName")),
            purchaserEmail: String(form.get("email")),
            quantity: Number(form.get("quantity")),
            discountCode:
              String(form.get("discountCode") || "").trim() || undefined,
            paymentMethod: String(form.get("paymentMethod")) as
              "STRIPE" | "INVOICE",
            claimExpiryDays: Number(form.get("claimExpiryDays")),
            billingCompany: String(form.get("billingCompany") || ""),
            billingAddress: String(form.get("billingAddress") || ""),
            purchaseOrderNumber: String(form.get("purchaseOrderNumber") || ""),
            termsAccepted,
            termsDocumentUpdatedAt,
            attribution: utmTouchFromSearchParams(
              new URLSearchParams(window.location.search),
            ),
          });
          setLoading(false);
          if ("error" in result && result.error) return setError(result.error);
          const token = result.data!.accessToken;
          window.location.assign(`/events/${event.slug}/register/group?order=${encodeURIComponent(token)}`);
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="group-purchaser-first-name"
              className="mb-1 block text-sm font-medium"
            >
              Purchaser first name{" "}
              <span className="text-red-600" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="group-purchaser-first-name"
              name="firstName"
              required
              aria-required="true"
              autoComplete="given-name"
              maxLength={100}
              className="w-full rounded border px-3 py-2"
              placeholder="Purchaser first name"
            />
          </div>
          <div>
            <label
              htmlFor="group-purchaser-last-name"
              className="mb-1 block text-sm font-medium"
            >
              Purchaser last name{" "}
              <span className="text-red-600" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="group-purchaser-last-name"
              name="lastName"
              required
              aria-required="true"
              autoComplete="family-name"
              maxLength={100}
              className="w-full rounded border px-3 py-2"
              placeholder="Purchaser last name"
            />
          </div>
          <div className="sm:col-span-2">
            <label
              htmlFor="group-purchaser-email"
              className="mb-1 block text-sm font-medium"
            >
              Purchaser email{" "}
              <span className="text-red-600" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="group-purchaser-email"
              name="email"
              type="email"
              required
              aria-required="true"
              autoComplete="email"
              className="w-full rounded border px-3 py-2"
              placeholder="Purchaser email"
            />
          </div>
        </div>
        <label className="block" htmlFor="group-ticket-type">
          Ticket
          <select
            id="group-ticket-type"
            name="ticketTypeId"
            required
            aria-required="true"
            className="mt-1 w-full rounded border px-3 py-2"
          >
            {event.ticketTypes.map((ticket) => (
              <option key={ticket.id} value={ticket.id}>
                {ticket.name} — {formatCentsUsd(ticket.price)}
              </option>
            ))}
          </select>
          <p className="mt-1 text-sm text-gray-500">
            Applicable tax calculated at checkout.{" "}
            <Link href="/refunds" className="underline hover:text-gray-800">
              Refund policy
            </Link>
            {refundDeadlineLabel
              ? ` — refunds and transfers through ${refundDeadlineLabel}`
              : ""}
            .
          </p>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label htmlFor="group-quantity">
            Seats
            <input
              id="group-quantity"
              name="quantity"
              type="number"
              min="2"
              max="100"
              defaultValue="5"
              required
              aria-required="true"
              className="mt-1 w-full rounded border px-3 py-2"
            />
          </label>
          <label htmlFor="group-claim-expiry">
            Claim window (days)
            <input
              id="group-claim-expiry"
              name="claimExpiryDays"
              type="number"
              min="1"
              max="365"
              defaultValue="30"
              required
              aria-required="true"
              className="mt-1 w-full rounded border px-3 py-2"
            />
          </label>
        </div>
        <label className="block" htmlFor="group-discount">
          Discount code
          <input
            id="group-discount"
            name="discountCode"
            type="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={64}
            className="mt-1 w-full rounded border px-3 py-2 font-mono uppercase"
            placeholder="Enter code (optional)"
          />
        </label>
        <fieldset>
          <legend className="font-medium">Payment</legend>
          <label className="mr-5">
            <input
              type="radio"
              name="paymentMethod"
              value="STRIPE"
              defaultChecked
              className="mr-2"
            />
            Card
          </label>
          <label>
            <input
              type="radio"
              name="paymentMethod"
              value="INVOICE"
              className="mr-2"
            />
            Invoice
          </label>
        </fieldset>
        <div>
          <label
            htmlFor="group-billing-company"
            className="mb-1 block text-sm font-medium"
          >
            Company
          </label>
          <input
            id="group-billing-company"
            name="billingCompany"
            autoComplete="organization"
            maxLength={200}
            className="w-full rounded border px-3 py-2"
            placeholder="Company (required for invoice)"
          />
        </div>
        <div>
          <label
            htmlFor="group-billing-address"
            className="mb-1 block text-sm font-medium"
          >
            Billing address
          </label>
          <textarea
            id="group-billing-address"
            name="billingAddress"
            autoComplete="street-address"
            maxLength={1000}
            className="w-full rounded border px-3 py-2"
            placeholder="Billing address (required for invoice)"
          />
        </div>
        <div>
          <label
            htmlFor="group-po-number"
            className="mb-1 block text-sm font-medium"
          >
            Purchase order number
          </label>
          <input
            id="group-po-number"
            name="purchaseOrderNumber"
            maxLength={100}
            className="w-full rounded border px-3 py-2"
            placeholder="Purchase order number (optional)"
          />
        </div>
        {/*
          Accessible name is only the agreement clause. Helper text that
          mentions "seats" lives in aria-describedby so it does not share
          the quantity field's "Seats" label (Playwright + SR name collision).
        */}
        <div>
          <label
            htmlFor="group-terms-accepted"
            className="flex items-start gap-2 text-sm text-gray-900"
          >
            <input
              id="group-terms-accepted"
              type="checkbox"
              checked={termsAccepted}
              onChange={(e) => setTermsAccepted(e.target.checked)}
              required
              aria-required="true"
              aria-describedby="group-terms-help"
              className="mt-0.5 rounded"
            />
            <span className="font-medium">
              I agree to the{" "}
              <Link
                href="/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-blue-800"
              >
                Terms of Service
              </Link>{" "}
              <span className="text-red-600" aria-hidden="true">
                *
              </span>
            </span>
          </label>
          <p id="group-terms-help" className="mt-1 pl-6 text-sm text-gray-600">
            Required. The group purchaser accepts once for all seats in this
            order.
          </p>
        </div>
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        <button
          disabled={loading || !event.ticketSaleOpen || !termsAccepted}
          className="w-full rounded bg-blue-600 px-4 py-3 font-semibold text-white disabled:bg-gray-400"
        >
          {loading ? "Creating order…" : "Create group order"}
        </button>
      </form>
    </main>
  );
}
