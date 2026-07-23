'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Megaphone,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  CAMPAIGN_INTENTS,
  intentLabel,
  type CampaignIntent,
  type ChannelHint,
  type LandingTarget,
} from '@/lib/promotions/types';
import {
  deletePromotionAssetSet,
  exportPromotionAssetSet,
  generatePromotionAssets,
} from './actions';

type VariantRow = {
  id: string;
  variantIndex: number;
  headline: string;
  body: string;
  cta: string;
  imageUrl: string | null;
  imageProvider: string | null;
  landingUrl: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string | null;
};

type AssetSetRow = {
  id: string;
  intent: string;
  landingTarget: string;
  channelHint: string;
  copySource: string | null;
  status: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  createdAt: string;
  variants: VariantRow[];
};

const INTENT_OPTIONS: { value: CampaignIntent; label: string }[] =
  CAMPAIGN_INTENTS.map((value) => ({
    value,
    label: intentLabel(value),
  }));

const LANDING_OPTIONS: { value: LandingTarget; label: string }[] = [
  { value: 'register', label: 'Registration' },
  { value: 'cfp', label: 'CFP' },
  { value: 'event', label: 'Event home' },
];

const CHANNEL_OPTIONS: { value: ChannelHint; label: string }[] = [
  { value: 'meta', label: 'Meta (Facebook/Instagram)' },
  { value: 'google', label: 'Google Ads' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'generic', label: 'Generic / other' },
];

export function PromotionsClient({
  event,
  assetSets: initialSets,
}: {
  event: {
    id: string;
    name: string;
    slug: string;
    cfpOpen: boolean;
    ticketSaleOpen: boolean;
  };
  assetSets: AssetSetRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [assetSets, setAssetSets] = useState(initialSets);

  const defaultLanding: LandingTarget = event.ticketSaleOpen
    ? 'register'
    : event.cfpOpen
      ? 'cfp'
      : 'event';

  const [intent, setIntent] = useState<CampaignIntent>('early_bird');
  const [landingTarget, setLandingTarget] =
    useState<LandingTarget>(defaultLanding);
  const [channelHint, setChannelHint] = useState<ChannelHint>('meta');
  const [count, setCount] = useState(3);
  const [brief, setBrief] = useState('');
  const [includeCreative, setIncludeCreative] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSets[0]?.id ?? null
  );

  const selected = useMemo(
    () => assetSets.find((s) => s.id === selectedId) ?? assetSets[0] ?? null,
    [assetSets, selectedId]
  );

  const handleGenerate = () => {
    startTransition(async () => {
      const result = await generatePromotionAssets({
        eventId: event.id,
        slug: event.slug,
        intent,
        landingTarget,
        channelHint,
        count,
        brief: brief.trim() || undefined,
        includeCreative,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        result.copySource === 'llm'
          ? 'Ad assets generated (AI copy + creative).'
          : 'Ad assets generated (template copy — set ANTHROPIC_API_KEY for AI voice).'
      );
      setSelectedId(result.assetSetId);
      router.refresh();
      // Optimistically prepend from package until refresh settles.
      const pkg = result.package;
      const row: AssetSetRow = {
        id: result.assetSetId,
        intent: String(pkg.intent),
        landingTarget: pkg.landingTarget,
        channelHint: pkg.channelHint,
        copySource: result.copySource,
        status: 'READY',
        utmSource: pkg.variants[0]?.utm.source ?? '',
        utmMedium: pkg.variants[0]?.utm.medium ?? '',
        utmCampaign: pkg.variants[0]?.utm.campaign ?? '',
        createdAt: pkg.generatedAt,
        variants: pkg.variants.map((v) => ({
          id: `${result.assetSetId}-${v.index}`,
          variantIndex: v.index,
          headline: v.copy.headline,
          body: v.copy.body,
          cta: v.copy.cta,
          imageUrl: v.creative?.imageUrl ?? null,
          imageProvider: v.creative?.provider ?? null,
          landingUrl: v.landingUrl,
          utmSource: v.utm.source,
          utmMedium: v.utm.medium,
          utmCampaign: v.utm.campaign,
          utmContent: v.utm.content ?? null,
        })),
      };
      setAssetSets((prev) => [row, ...prev.filter((s) => s.id !== row.id)]);
    });
  };

  const handleExport = (assetSetId: string) => {
    startTransition(async () => {
      const result = await exportPromotionAssetSet({
        eventId: event.id,
        slug: event.slug,
        assetSetId,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      const blob = new Blob([result.json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = result.filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Exported channel-ready JSON package.');
    });
  };

  const handleDelete = (assetSetId: string) => {
    if (!confirm('Delete this ad asset set? This cannot be undone.')) return;
    startTransition(async () => {
      const result = await deletePromotionAssetSet({
        eventId: event.id,
        slug: event.slug,
        assetSetId,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setAssetSets((prev) => prev.filter((s) => s.id !== assetSetId));
      if (selectedId === assetSetId) setSelectedId(null);
      toast.success('Deleted.');
      router.refresh();
    });
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
    } catch {
      toast.error('Could not copy');
    }
  };

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <div className="flex items-center gap-2 text-purple-300">
          <Megaphone className="size-5" aria-hidden />
          <span className="text-xs font-semibold uppercase tracking-wider">
            Promotions foundation · #436
          </span>
        </div>
        <h1 className="text-2xl font-semibold text-white">
          Ad assets for {event.name}
        </h1>
        <p className="max-w-3xl text-sm text-gray-400">
          Generate channel-ready copy and creative with consistent UTM tags on
          register/CFP landing links. This is the foundation for the promotions
          EPIC (#85): Meta wiring (#437) and the skills library (#438) consume
          the exported package shape.
        </p>
      </header>

      <section className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-4">
        <h2 className="text-sm font-semibold text-white flex items-center gap-2">
          <Sparkles className="size-4 text-purple-400" aria-hidden />
          Generate variants
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block space-y-1.5 text-sm">
            <span className="text-gray-300">Campaign intent</span>
            <select
              value={intent}
              onChange={(e) => setIntent(e.target.value as CampaignIntent)}
              className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white"
            >
              {INTENT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="text-gray-300">Landing page</span>
            <select
              value={landingTarget}
              onChange={(e) =>
                setLandingTarget(e.target.value as LandingTarget)
              }
              className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white"
            >
              {LANDING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="text-gray-300">Channel (UTM source)</span>
            <select
              value={channelHint}
              onChange={(e) => setChannelHint(e.target.value as ChannelHint)}
              className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white"
            >
              {CHANNEL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="text-gray-300">Variants</span>
            <select
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white"
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="block space-y-1.5 text-sm">
          <span className="text-gray-300">Optional brief</span>
          <textarea
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            rows={2}
            maxLength={1500}
            placeholder="e.g. Emphasize early-bird ends Friday; highlight enterprise track."
            className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white placeholder:text-gray-500"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-300">
          <input
            type="checkbox"
            checked={includeCreative}
            onChange={(e) => setIncludeCreative(e.target.checked)}
            className="rounded border-gray-600"
          />
          Generate matching creative images (Nano Banana when configured;
          otherwise B22-style prompt + placeholder)
        </label>
        <button
          type="button"
          onClick={handleGenerate}
          disabled={isPending}
          className="inline-flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-500 disabled:opacity-50"
        >
          {isPending ? (
            <Loader2 className="size-4 animate-spin" aria-hidden />
          ) : (
            <Sparkles className="size-4" aria-hidden />
          )}
          Generate ad assets
        </button>
      </section>

      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        <aside className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
            Saved sets ({assetSets.length})
          </h2>
          {assetSets.length === 0 ? (
            <p className="text-sm text-gray-500">
              No assets yet. Generate your first set above.
            </p>
          ) : (
            <ul className="space-y-1">
              {assetSets.map((set) => (
                <li key={set.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(set.id)}
                    className={`w-full rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                      selected?.id === set.id
                        ? 'bg-purple-600/30 text-white border border-purple-500/50'
                        : 'bg-gray-800/50 text-gray-300 hover:bg-gray-800 border border-transparent'
                    }`}
                  >
                    <div className="font-medium">{intentLabel(set.intent)}</div>
                    <div className="text-xs text-gray-400">
                      {set.channelHint} · {set.variants.length} variants
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="space-y-4">
          {!selected ? (
            <div className="rounded-xl border border-dashed border-gray-700 p-10 text-center text-sm text-gray-500">
              Generate assets to preview headlines, CTAs, creatives, and
              UTM-tagged landing links.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-white">
                    {intentLabel(selected.intent)}
                  </h2>
                  <p className="text-xs text-gray-400">
                    utm_source={selected.utmSource} · utm_medium=
                    {selected.utmMedium} · utm_campaign={selected.utmCampaign}
                    {selected.copySource
                      ? ` · copy: ${selected.copySource}`
                      : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleExport(selected.id)}
                    disabled={isPending}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    <Download className="size-3.5" aria-hidden />
                    Export JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(selected.id)}
                    disabled={isPending}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-900/50 bg-red-950/40 px-3 py-1.5 text-sm text-red-300 hover:bg-red-950/70 disabled:opacity-50"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                    Delete
                  </button>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {selected.variants.map((v) => (
                  <article
                    key={v.id}
                    className="flex flex-col rounded-xl border border-gray-700 bg-gray-900/60 overflow-hidden"
                  >
                    {v.imageUrl ? (
                      <div
                        className="relative bg-gray-800"
                        style={{ aspectRatio: '1.91 / 1' }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={v.imageUrl}
                          alt={v.headline}
                          className="h-full w-full object-cover"
                        />
                        {v.imageProvider && (
                          <span className="absolute bottom-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-gray-200">
                            {v.imageProvider}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div
                        className="flex items-center justify-center bg-gray-800 text-xs text-gray-500"
                        style={{ aspectRatio: '1.91 / 1' }}
                      >
                        No creative
                      </div>
                    )}
                    <div className="flex flex-1 flex-col gap-2 p-4">
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-gray-500">
                          Headline
                        </p>
                        <p className="font-semibold text-white">{v.headline}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-gray-500">
                          Body
                        </p>
                        <p className="text-sm text-gray-300">{v.body}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-gray-500">
                          CTA
                        </p>
                        <p className="text-sm font-medium text-purple-300">
                          {v.cta}
                        </p>
                      </div>
                      <div className="mt-auto space-y-1 pt-2 border-t border-gray-800">
                        <p className="text-[10px] uppercase tracking-wider text-gray-500">
                          Landing (UTM)
                        </p>
                        <a
                          href={v.landingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="break-all text-xs text-blue-400 hover:underline inline-flex items-start gap-1"
                        >
                          <ExternalLink
                            className="size-3 shrink-0 mt-0.5"
                            aria-hidden
                          />
                          {v.landingUrl}
                        </a>
                        <button
                          type="button"
                          onClick={() => copyText(v.landingUrl, 'Landing URL')}
                          className="inline-flex items-center gap-1 text-xs text-gray-400 hover:text-gray-200"
                        >
                          <Copy className="size-3" aria-hidden />
                          Copy URL
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
