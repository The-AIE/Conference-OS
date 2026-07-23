/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createGroupOrder, updateGroupSeat } from "./actions";
import { utmTouchFromSearchParams } from "@/lib/marketing-attribution";
import {
  StripeTestCardHelp,
  StripeTestModeBanner,
} from "@/components/stripe-test-mode";

type EventData = {
  id: string;
  slug: string;
  name: string;
  ticketSaleOpen: boolean;
  ticketTypes: Array<{
    id: string;
    name: string;
    description: string | null;
    price: number;
  }>;
  discountCodes: Array<{ id: string; code: string }>;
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
}: {
  event: EventData;
  groupOrder: OrderData | null;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [requestKey] = useState(() => crypto.randomUUID());
  const [inviteEmails, setInviteEmails] = useState<Record<string, string>>({});

  if (groupOrder) {
    const claimed = groupOrder.seats.filter((seat) => seat.claimedAt).length;
    return (
      <main className="mx-auto max-w-4xl px-4 py-12 text-gray-900">
        <StripeTestModeBanner />
        <h1 className="text-3xl font-bold">Manage group seats</h1>
        <p className="mt-2">
          {groupOrder.ticketType.name} · {claimed}/{groupOrder.quantity} claimed
          · ${(groupOrder.amountCents / 100).toFixed(2)} ·{" "}
          {groupOrder.paymentStatus.toLowerCase()}
        </p>
        <p className="mt-1 text-sm text-gray-600">
          Claims close {new Date(groupOrder.claimExpiresAt).toLocaleString()}.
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
          groupOrder.paymentStatus === "PENDING" && (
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
      <form
        className="mt-8 space-y-4 rounded border bg-white p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setLoading(true);
          setError("");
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
            discountCodeId:
              String(form.get("discountCodeId") || "") || undefined,
            paymentMethod: String(form.get("paymentMethod")) as
              "STRIPE" | "INVOICE",
            claimExpiryDays: Number(form.get("claimExpiryDays")),
            billingCompany: String(form.get("billingCompany") || ""),
            billingAddress: String(form.get("billingAddress") || ""),
            purchaseOrderNumber: String(form.get("purchaseOrderNumber") || ""),
            attribution: utmTouchFromSearchParams(
              new URLSearchParams(window.location.search),
            ),
          });
          setLoading(false);
          if ("error" in result && result.error) return setError(result.error);
          const token = result.data!.accessToken;
          router.push(`/events/${event.slug}/register/group?order=${token}`);
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <input
            name="firstName"
            required
            maxLength={100}
            className="rounded border px-3 py-2"
            placeholder="Purchaser first name"
          />
          <input
            name="lastName"
            required
            maxLength={100}
            className="rounded border px-3 py-2"
            placeholder="Purchaser last name"
          />
          <input
            name="email"
            type="email"
            required
            className="rounded border px-3 py-2 sm:col-span-2"
            placeholder="Purchaser email"
          />
        </div>
        <label className="block">
          Ticket
          <select
            name="ticketTypeId"
            required
            className="mt-1 w-full rounded border px-3 py-2"
          >
            {event.ticketTypes.map((ticket) => (
              <option key={ticket.id} value={ticket.id}>
                {ticket.name} — ${(ticket.price / 100).toFixed(2)}
              </option>
            ))}
          </select>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label>
            Seats
            <input
              name="quantity"
              type="number"
              min="2"
              max="100"
              defaultValue="5"
              required
              className="mt-1 w-full rounded border px-3 py-2"
            />
          </label>
          <label>
            Claim window (days)
            <input
              name="claimExpiryDays"
              type="number"
              min="1"
              max="365"
              defaultValue="30"
              required
              className="mt-1 w-full rounded border px-3 py-2"
            />
          </label>
        </div>
        <label className="block">
          Discount
          <select
            name="discountCodeId"
            className="mt-1 w-full rounded border px-3 py-2"
          >
            <option value="">No group discount</option>
            {event.discountCodes.map((code) => (
              <option key={code.id} value={code.id}>
                {code.code}
              </option>
            ))}
          </select>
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
        <input
          name="billingCompany"
          maxLength={200}
          className="w-full rounded border px-3 py-2"
          placeholder="Company (required for invoice)"
        />
        <textarea
          name="billingAddress"
          maxLength={1000}
          className="w-full rounded border px-3 py-2"
          placeholder="Billing address (required for invoice)"
        />
        <input
          name="purchaseOrderNumber"
          maxLength={100}
          className="w-full rounded border px-3 py-2"
          placeholder="Purchase order number (optional)"
        />
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        <button
          disabled={loading || !event.ticketSaleOpen}
          className="w-full rounded bg-blue-600 px-4 py-3 font-semibold text-white disabled:bg-gray-400"
        >
          {loading ? "Creating order…" : "Create group order"}
        </button>
      </form>
    </main>
  );
}
