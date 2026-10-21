"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from "react";
import { toast } from "sonner";
import { SiteAnnouncementBanner } from "@/components/site-announcement-banner";
import {
  ANNOUNCEMENT_MAX,
  ANNOUNCEMENT_MIN_CONTRAST,
  ANNOUNCEMENT_PRESETS,
  PRESET_COLORS,
  contrastRatio,
  resolveAnnouncementColors,
  type AnnouncementPreset,
  type SiteAnnouncementView,
} from "@/lib/site-announcement";
import { saveSiteAnnouncement } from "./actions";

const inputClass =
  "mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500";
const labelClass = "block text-sm font-medium text-gray-200";

const PRESET_LABELS: Record<AnnouncementPreset, string> = {
  ORANGE: "Orange",
  BLUE: "Blue",
  NAVY: "Navy",
  LIGHT: "Light",
  GREEN: "Green",
  CUSTOM: "Custom colors",
};

type TextKey = "headline" | "message" | "detail" | "linkLabel" | "linkHref";

export default function AnnouncementAdminClient({ initial }: { initial: SiteAnnouncementView }) {
  const [draft, setDraft] = useState<SiteAnnouncementView>(initial);
  const [pending, setPending] = useState(false);

  const set = <K extends keyof SiteAnnouncementView>(key: K, value: SiteAnnouncementView[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));
  const text = (key: TextKey) => draft[key] ?? "";
  const setText = (key: TextKey, value: string) => set(key, value === "" ? null : value);

  const colors = resolveAnnouncementColors(draft);
  const ratio = contrastRatio(colors.background, colors.text);
  const previewable = Boolean(draft.headline || draft.message || draft.detail);

  const save = async () => {
    setPending(true);
    try {
      const result = await saveSiteAnnouncement(draft);
      if (result.ok) {
        setDraft(result.announcement);
        toast.success(result.announcement.enabled ? "Announcement saved and live" : "Announcement saved (off)");
      } else {
        toast.error(result.error);
      }
    } catch (error) {
      toast.error("Failed to save the announcement");
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "announcement-admin-client",
      });
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="space-y-6">
      <section aria-labelledby="announcement-preview" className="rounded-lg border border-gray-700 bg-gray-800 p-5">
        <h2 id="announcement-preview" className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-400">
          Preview
        </h2>
        {previewable ? (
          <div className="overflow-hidden rounded-md">
            <SiteAnnouncementBanner announcement={draft} />
          </div>
        ) : (
          <p className="text-sm text-gray-400">Add a headline, message, or detail to see the strip.</p>
        )}
        <p className={`mt-3 text-xs ${ratio < ANNOUNCEMENT_MIN_CONTRAST ? "text-red-400" : "text-gray-400"}`}>
          Text contrast {ratio.toFixed(1)}:1 (needs {ANNOUNCEMENT_MIN_CONTRAST}:1)
        </p>
      </section>

      <form
        className="space-y-5 rounded-lg border border-gray-700 bg-gray-800 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="flex items-center gap-3">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(event) => set("enabled", event.target.checked)}
            className="h-5 w-5 rounded border-gray-600"
          />
          <span className="text-sm font-medium text-white">Show the announcement on every public page</span>
        </label>

        <div>
          <label className={labelClass} htmlFor="ann-headline">Headline (bold)</label>
          <input id="ann-headline" className={inputClass} maxLength={ANNOUNCEMENT_MAX.headline} value={text("headline")} onChange={(e) => setText("headline", e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="ann-message">Message</label>
          <input id="ann-message" className={inputClass} maxLength={ANNOUNCEMENT_MAX.message} value={text("message")} onChange={(e) => setText("message", e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="ann-detail">Detail (kept on one line)</label>
          <input id="ann-detail" className={inputClass} maxLength={ANNOUNCEMENT_MAX.detail} value={text("detail")} onChange={(e) => setText("detail", e.target.value)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass} htmlFor="ann-link-label">Link text</label>
            <input id="ann-link-label" className={inputClass} maxLength={ANNOUNCEMENT_MAX.linkLabel} value={text("linkLabel")} onChange={(e) => setText("linkLabel", e.target.value)} />
          </div>
          <div>
            <label className={labelClass} htmlFor="ann-link-href">Link to</label>
            <input id="ann-link-href" className={inputClass} placeholder="/events/your-event or https://…" value={text("linkHref")} onChange={(e) => setText("linkHref", e.target.value)} />
          </div>
        </div>

        <fieldset>
          <legend className={labelClass}>Style</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {ANNOUNCEMENT_PRESETS.map((preset) => {
              const swatch = preset === "CUSTOM" ? null : PRESET_COLORS[preset];
              return (
                <label
                  key={preset}
                  className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm text-white ${
                    draft.preset === preset ? "border-blue-500 bg-blue-600/20" : "border-gray-600"
                  }`}
                >
                  <input
                    type="radio"
                    name="ann-preset"
                    className="sr-only"
                    checked={draft.preset === preset}
                    onChange={() => set("preset", preset)}
                  />
                  {swatch ? (
                    <span className="h-4 w-4 rounded-full border border-white/40" style={{ backgroundColor: swatch.background }} aria-hidden="true" />
                  ) : null}
                  {PRESET_LABELS[preset]}
                </label>
              );
            })}
          </div>
          {draft.preset === "CUSTOM" ? (
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="ann-bg">Background (#RRGGBB)</label>
                <input id="ann-bg" className={inputClass} placeholder="#EF8B39" value={draft.backgroundColor ?? ""} onChange={(e) => set("backgroundColor", e.target.value || null)} />
              </div>
              <div>
                <label className={labelClass} htmlFor="ann-fg">Text (#RRGGBB)</label>
                <input id="ann-fg" className={inputClass} placeholder="#0F172A" value={draft.textColor ?? ""} onChange={(e) => set("textColor", e.target.value || null)} />
              </div>
            </div>
          ) : null}
        </fieldset>

        <fieldset>
          <legend className={labelClass}>Alignment</legend>
          <div className="mt-2 flex gap-4 text-sm text-white">
            {(["CENTER", "LEFT"] as const).map((align) => (
              <label key={align} className="flex min-h-11 items-center gap-2">
                <input type="radio" name="ann-align" checked={draft.align === align} onChange={() => set("align", align)} />
                {align === "CENTER" ? "Centered" : "Left"}
              </label>
            ))}
          </div>
        </fieldset>

        <button
          type="submit"
          disabled={pending}
          className="inline-flex min-h-11 items-center rounded-md bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save announcement"}
        </button>
      </form>
    </div>
  );
}
