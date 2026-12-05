"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from "react";
import { Tag } from "lucide-react";
import type { PartnerDiscountCodeView } from "@/lib/partner-discount-code";

/**
 * the partner's own community discount code. The view is resolved
 * server-side from this EventSponsor only; this component just renders it.
 */
export default function PartnerDiscountCodePanel({
  discount,
  partnerPagePath = null,
  registerLinkPath = null,
}: {
  discount: PartnerDiscountCodeView;
  /** Public partner page, set only when its Register button applies this code. */
  partnerPagePath?: string | null;
  /** Registration link carrying the code, shared when the partner page does not apply it. */
  registerLinkPath?: string | null;
}) {
  const sharePath = partnerPagePath ?? registerLinkPath;
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const [linkStatus, setLinkStatus] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const [linkText, setLinkText] = useState("");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(discount.code);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  };

  const copyLink = async () => {
    if (!sharePath) return;
    const url = `${window.location.origin}${sharePath}`;
    setLinkText(url);
    try {
      await navigator.clipboard.writeText(url);
      setLinkStatus("copied");
    } catch {
      setLinkStatus("failed");
    }
  };
  const showPageLink = Boolean(sharePath) && discount.isActive && !discount.isMasked;

  const badge = discount.isExpired
    ? { label: "Expired", className: "bg-red-100 text-red-800" }
    : discount.isExhausted
      ? { label: "Fully redeemed", className: "bg-amber-100 text-amber-900" }
      : discount.isBeforeSales
        ? {
            label: "Available when ticket sales open",
            className: "bg-blue-100 text-blue-800",
          }
        : { label: "Active", className: "bg-emerald-100 text-emerald-800" };

  return (
    <section
      className="mt-8 rounded-lg border border-gray-200 bg-white p-5"
      aria-labelledby="partner-discount-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="partner-discount-heading"
          className="flex items-center gap-2 text-lg font-semibold text-gray-900"
        >
          <Tag className="h-5 w-5 text-[#0055FF]" aria-hidden /> Your community
          discount code
        </h2>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.className}`}
        >
          {badge.label}
        </span>
      </div>
      <p className="mt-1 text-sm text-gray-600">
        Share this code with your members. It gives {discount.discountLabel} at
        checkout.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <code
          className="rounded-md border border-gray-300 bg-gray-50 px-3 py-2 font-mono text-lg font-semibold tracking-wide text-gray-900"
          data-testid="partner-discount-code"
        >
          {discount.code}
        </code>
        {!discount.isMasked && (
          <button
            type="button"
            onClick={copy}
            aria-label="Copy discount code"
            className="rounded-md bg-[#0055FF] px-3 py-2 text-sm font-semibold text-white hover:bg-[#0044CC]"
          >
            {copyStatus === "copied" ? "Copied" : "Copy"}
          </button>
        )}
        <span
          role="status"
          aria-live="polite"
          className="text-xs text-gray-600"
        >
          {copyStatus === "copied"
            ? "Code copied to clipboard."
            : copyStatus === "failed"
              ? "Could not copy. Select the code and copy it manually."
              : ""}
        </span>
      </div>

      {showPageLink ? (
        <div className="mt-4">
          <p className="text-sm text-gray-600">
            {partnerPagePath
              ? "Anyone who registers from your partner page gets the discount automatically."
              : "Share this link with your members. It opens registration with your code applied."}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <code
              className="min-w-0 break-all rounded-md border border-gray-300 bg-gray-50 px-3 py-2 font-mono text-sm text-gray-900"
              data-testid="partner-page-path"
            >
              {sharePath}
            </code>
            <button
              type="button"
              onClick={copyLink}
              aria-label={partnerPagePath ? "Copy partner page link" : "Copy registration link"}
              className="rounded-md border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50"
            >
              {linkStatus === "copied" ? "Copied" : "Copy link"}
            </button>
            <span
              role="status"
              aria-live="polite"
              className="text-xs text-gray-600"
            >
              {linkStatus === "copied" ? (
                "Link copied to clipboard."
              ) : linkStatus === "failed" ? (
                <>
                  Could not copy. Select and copy:{" "}
                  <span className="select-all break-all font-mono text-gray-900">
                    {linkText}
                  </span>
                </>
              ) : (
                ""
              )}
            </span>
          </div>
        </div>
      ) : null}

      <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Discount
          </dt>
          <dd className="mt-0.5 text-gray-900">{discount.discountLabel}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Valid
          </dt>
          <dd className="mt-0.5 text-gray-900">
            {discount.validFromLabel} – {discount.validUntilLabel}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Redemptions
          </dt>
          <dd className="mt-0.5 text-gray-900">{discount.redemptionLabel}</dd>
        </div>
      </dl>
    </section>
  );
}
