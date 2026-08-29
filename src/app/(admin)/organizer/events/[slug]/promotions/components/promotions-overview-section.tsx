/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Megaphone } from "lucide-react";

export function PromotionsOverviewSection({
  eventName,
}: {
  eventName: string;
}) {
  return (
    <>
      <header className="space-y-2">
        <div className="flex items-center gap-2 text-purple-300">
          <Megaphone className="size-5" aria-hidden />
          <span className="text-xs font-semibold uppercase tracking-wider">
            Promotions
          </span>
        </div>
        <h1 className="text-2xl font-semibold text-white">
          Ad assets for {eventName}
        </h1>
      </header>

      <section
        className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-5 space-y-3"
        aria-labelledby="promotions-what-this-page-heading"
      >
        <h2
          id="promotions-what-this-page-heading"
          className="text-sm font-semibold text-amber-100"
        >
          What this page is for
        </h2>
        <div className="max-w-3xl space-y-2 text-sm text-amber-50/90">
          <p>
            <strong className="font-medium text-white">
              What it produces:
            </strong>{" "}
            downloadable ad asset packages — headlines, body copy,
            call-to-action text, optional image creatives, and landing URLs that
            already include UTM tracking parameters so you can measure
            registrations later.
          </p>
          <p>
            <strong className="font-medium text-white">
              What this page does not do:
            </strong>{" "}
            it does <em>not</em> push, create, publish, or spend campaigns on
            Meta, Google, or LinkedIn. Choosing a channel when you generate
            assets is only a packaging hint (wording and UTM source labels).
            Account toggles below control whether ConferenceOS may use a
            connected ad account for connection tests and status management of
            campaigns that already exist in this event — not platform campaign
            creation from this page.
          </p>
          <p>
            <strong className="font-medium text-white">
              What you are expected to do with the output:
            </strong>{" "}
            export the JSON package (or copy the text and landing links), then
            create and manage campaigns in Meta Ads Manager, Google Ads, or
            LinkedIn Campaign Manager yourself. Keep the UTM-tagged landing URLs
            so paid registrations can be attributed later.
          </p>
        </div>
      </section>
    </>
  );
}
