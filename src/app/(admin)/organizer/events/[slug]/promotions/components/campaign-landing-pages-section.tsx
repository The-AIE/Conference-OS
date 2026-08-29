"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import type { CampaignLandingSections } from "@/lib/campaign-landing-page";
import { campaignLandingPublicPath } from "@/lib/campaign-landing-page";
import {
  createCampaignLandingPage,
  setCampaignLandingPageStatus,
  updateCampaignLandingPage,
} from "../actions";
import type { CampaignLandingPageRow } from "../promotions-client-types";

type FormState = {
  id: string | null;
  pageSlug: string;
  title: string;
  audienceLabel: string;
  utmCampaignDefault: string;
  adAssetSetId: string;
  heroHeadline: string;
  heroSubhead: string;
  heroCtaLabel: string;
  proofLines: string;
  valueHeadline: string;
  valueBody: string;
  faqLines: string;
  ctaHeadline: string;
  ctaBody: string;
  ctaLabel: string;
};

const EMPTY_FORM: FormState = {
  id: null,
  pageSlug: "",
  title: "",
  audienceLabel: "",
  utmCampaignDefault: "",
  adAssetSetId: "",
  heroHeadline: "",
  heroSubhead: "",
  heroCtaLabel: "",
  proofLines: "",
  valueHeadline: "",
  valueBody: "",
  faqLines: "",
  ctaHeadline: "",
  ctaBody: "",
  ctaLabel: "",
};

function linesToProof(lines: string): CampaignLandingSections["proofStrip"] {
  const items = lines
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [label, value] = line.split("|").map((part) => part.trim());
      return value ? { label, value } : { label };
    })
    .filter((item) => item.label);
  return items.length > 0 ? { items } : undefined;
}

function linesToFaq(lines: string): CampaignLandingSections["faq"] {
  const items = lines
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [question, ...rest] = line.split("|");
      const answer = rest.join("|").trim();
      return { question: question.trim(), answer };
    })
    .filter((item) => item.question && item.answer);
  return items.length > 0 ? { items } : undefined;
}

function formToSections(form: FormState): CampaignLandingSections {
  return {
    hero:
      form.heroHeadline || form.heroSubhead || form.heroCtaLabel
        ? {
            headline: form.heroHeadline || undefined,
            subhead: form.heroSubhead || undefined,
            ctaLabel: form.heroCtaLabel || undefined,
          }
        : undefined,
    proofStrip: linesToProof(form.proofLines),
    valueProp:
      form.valueHeadline || form.valueBody
        ? {
            headline: form.valueHeadline || undefined,
            body: form.valueBody || undefined,
          }
        : undefined,
    faq: linesToFaq(form.faqLines),
    ctaBand:
      form.ctaHeadline || form.ctaBody || form.ctaLabel
        ? {
            headline: form.ctaHeadline || undefined,
            body: form.ctaBody || undefined,
            ctaLabel: form.ctaLabel || undefined,
          }
        : undefined,
  };
}

function rowToForm(row: CampaignLandingPageRow): FormState {
  const sections = row.sections;
  return {
    id: row.id,
    pageSlug: row.slug,
    title: row.title,
    audienceLabel: row.audienceLabel,
    utmCampaignDefault: row.utmCampaignDefault ?? "",
    adAssetSetId: row.adAssetSetId ?? "",
    heroHeadline: sections.hero?.headline ?? "",
    heroSubhead: sections.hero?.subhead ?? "",
    heroCtaLabel: sections.hero?.ctaLabel ?? "",
    proofLines: (sections.proofStrip?.items ?? [])
      .map((item) => (item.value ? `${item.label}|${item.value}` : item.label))
      .join("\n"),
    valueHeadline: sections.valueProp?.headline ?? "",
    valueBody: sections.valueProp?.body ?? "",
    faqLines: (sections.faq?.items ?? [])
      .map((item) => `${item.question}|${item.answer}`)
      .join("\n"),
    ctaHeadline: sections.ctaBand?.headline ?? "",
    ctaBody: sections.ctaBand?.body ?? "",
    ctaLabel: sections.ctaBand?.ctaLabel ?? "",
  };
}

const fieldClass =
  "w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white";
const labelClass = "block space-y-1.5 text-sm text-gray-300";

export function CampaignLandingPagesSection({
  eventId,
  eventSlug,
  pages,
  assetSets,
}: {
  eventId: string;
  eventSlug: string;
  pages: CampaignLandingPageRow[];
  assetSets: Array<{ id: string; utmCampaign: string; intent: string }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [rows, setRows] = useState(pages);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    setRows(pages);
  }, [pages]);

  const setField = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const save = (status?: CampaignLandingPageRow["status"]) => {
    startTransition(async () => {
      const payload = {
        eventId,
        slug: eventSlug,
        pageId: form.id ?? undefined,
        pageSlug: form.pageSlug,
        title: form.title,
        audienceLabel: form.audienceLabel,
        utmCampaignDefault: form.utmCampaignDefault,
        adAssetSetId: form.adAssetSetId,
        sections: formToSections(form),
        status,
      };
      const result = form.id
        ? await updateCampaignLandingPage(payload)
        : await createCampaignLandingPage(payload);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(form.id ? "Campaign page saved." : "Campaign page created.");
      setEditing(false);
      setForm(EMPTY_FORM);
      router.refresh();
    });
  };

  const setStatus = (
    pageId: string,
    next: CampaignLandingPageRow["status"],
  ) => {
    startTransition(async () => {
      const result = await setCampaignLandingPageStatus({
        eventId,
        slug: eventSlug,
        pageId,
        status: next,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setRows((prev) =>
        prev.map((row) => (row.id === pageId ? { ...row, status: next } : row)),
      );
      toast.success(`Page ${next.toLowerCase()}.`);
      router.refresh();
    });
  };

  return (
    <section
      className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-4"
      aria-labelledby="campaign-landing-pages-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="campaign-landing-pages-heading"
            className="text-sm font-semibold text-white"
          >
            Campaign landing pages
          </h2>
          <p className="mt-1 max-w-2xl text-xs text-gray-400">
            Extra public pages per event at /events/{eventSlug}/c/[slug]. Only
            populated sections render; empty sections stay off the page.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setForm(EMPTY_FORM);
            setEditing(true);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700"
        >
          <Plus className="size-3.5" aria-hidden />
          New page
        </button>
      </div>

      {rows.length === 0 && !editing ? (
        <p className="text-sm text-gray-400">
          No campaign pages yet. Create one to send paid traffic somewhere other
          than the event home or register form.
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-700 bg-gray-900/40 px-3 py-2 text-sm"
            >
              <div>
                <div className="font-medium text-white">{row.title}</div>
                <div className="text-[11px] text-gray-400">
                  {campaignLandingPublicPath(eventSlug, row.slug)} · {row.status}
                  {row.utmCampaignDefault
                    ? ` · utm_campaign=${row.utmCampaignDefault}`
                    : ""}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="rounded-md border border-gray-600 px-2 py-1 text-xs text-gray-200 hover:bg-gray-800"
                  onClick={() => {
                    setForm(rowToForm(row));
                    setEditing(true);
                  }}
                >
                  Edit
                </button>
                {row.status !== "PUBLISHED" ? (
                  <button
                    type="button"
                    disabled={isPending}
                    className="rounded-md border border-emerald-700 px-2 py-1 text-xs text-emerald-200 hover:bg-emerald-950"
                    onClick={() => setStatus(row.id, "PUBLISHED")}
                  >
                    Publish
                  </button>
                ) : null}
                {row.status !== "ARCHIVED" ? (
                  <button
                    type="button"
                    disabled={isPending}
                    className="rounded-md border border-gray-600 px-2 py-1 text-xs text-gray-300 hover:bg-gray-800"
                    onClick={() => setStatus(row.id, "ARCHIVED")}
                  >
                    Archive
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {editing ? (
        <form
          className="space-y-4 rounded-lg border border-gray-700 bg-gray-900/50 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={labelClass}>
              <span>Title</span>
              <input
                className={fieldClass}
                value={form.title}
                onChange={(e) => setField("title", e.target.value)}
                required
              />
            </label>
            <label className={labelClass}>
              <span>Slug</span>
              <input
                className={fieldClass}
                value={form.pageSlug}
                onChange={(e) => setField("pageSlug", e.target.value)}
                required
              />
            </label>
            <label className={labelClass}>
              <span>Audience label</span>
              <input
                className={fieldClass}
                value={form.audienceLabel}
                onChange={(e) => setField("audienceLabel", e.target.value)}
              />
            </label>
            <label className={labelClass}>
              <span>Default utm_campaign</span>
              <input
                className={fieldClass}
                value={form.utmCampaignDefault}
                onChange={(e) => setField("utmCampaignDefault", e.target.value)}
              />
            </label>
            <label className={labelClass}>
              <span>Linked ad asset set (optional)</span>
              <select
                className={fieldClass}
                value={form.adAssetSetId}
                onChange={(e) => setField("adAssetSetId", e.target.value)}
              >
                <option value="">None</option>
                {assetSets.map((set) => (
                  <option key={set.id} value={set.id}>
                    {set.intent} · {set.utmCampaign}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <fieldset className="space-y-3">
            <legend className="text-xs font-semibold uppercase tracking-wider text-gray-400">
              Hero (optional)
            </legend>
            <label className={labelClass}>
              <span>Headline</span>
              <input
                className={fieldClass}
                value={form.heroHeadline}
                onChange={(e) => setField("heroHeadline", e.target.value)}
              />
            </label>
            <label className={labelClass}>
              <span>Subhead</span>
              <textarea
                className={fieldClass}
                rows={2}
                value={form.heroSubhead}
                onChange={(e) => setField("heroSubhead", e.target.value)}
              />
            </label>
            <label className={labelClass}>
              <span>CTA label</span>
              <input
                className={fieldClass}
                value={form.heroCtaLabel}
                onChange={(e) => setField("heroCtaLabel", e.target.value)}
              />
            </label>
          </fieldset>

          <label className={labelClass}>
            <span>Proof strip (one item per line, label|value)</span>
            <textarea
              className={fieldClass}
              rows={3}
              value={form.proofLines}
              onChange={(e) => setField("proofLines", e.target.value)}
            />
          </label>

          <fieldset className="space-y-3">
            <legend className="text-xs font-semibold uppercase tracking-wider text-gray-400">
              Value prop (optional)
            </legend>
            <label className={labelClass}>
              <span>Headline</span>
              <input
                className={fieldClass}
                value={form.valueHeadline}
                onChange={(e) => setField("valueHeadline", e.target.value)}
              />
            </label>
            <label className={labelClass}>
              <span>Body</span>
              <textarea
                className={fieldClass}
                rows={4}
                value={form.valueBody}
                onChange={(e) => setField("valueBody", e.target.value)}
              />
            </label>
          </fieldset>

          <label className={labelClass}>
            <span>FAQ (one item per line, question|answer)</span>
            <textarea
              className={fieldClass}
              rows={4}
              value={form.faqLines}
              onChange={(e) => setField("faqLines", e.target.value)}
            />
          </label>

          <fieldset className="space-y-3">
            <legend className="text-xs font-semibold uppercase tracking-wider text-gray-400">
              CTA band (optional)
            </legend>
            <label className={labelClass}>
              <span>Headline</span>
              <input
                className={fieldClass}
                value={form.ctaHeadline}
                onChange={(e) => setField("ctaHeadline", e.target.value)}
              />
            </label>
            <label className={labelClass}>
              <span>Body</span>
              <textarea
                className={fieldClass}
                rows={2}
                value={form.ctaBody}
                onChange={(e) => setField("ctaBody", e.target.value)}
              />
            </label>
            <label className={labelClass}>
              <span>CTA label</span>
              <input
                className={fieldClass}
                value={form.ctaLabel}
                onChange={(e) => setField("ctaLabel", e.target.value)}
              />
            </label>
          </fieldset>

          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-nebula-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-nebula-500 disabled:opacity-50"
            >
              {isPending ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : null}
              Save
            </button>
            <button
              type="button"
              disabled={isPending}
              className="rounded-lg border border-gray-600 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-800"
              onClick={() => {
                setEditing(false);
                setForm(EMPTY_FORM);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
