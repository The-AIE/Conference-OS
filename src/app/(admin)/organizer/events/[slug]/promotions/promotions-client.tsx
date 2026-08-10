'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  BookOpen,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Loader2,
  Megaphone,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  Unlink,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  CAMPAIGN_INTENTS,
  intentLabel,
  type CampaignIntent,
  type ChannelHint,
  type LandingTarget,
} from '@/lib/promotions/types';
import type { AdChannelConnectionState } from '@/lib/promotions/channels/types';
import {
  deletePromotionAssetSet,
  exportPromotionAssetSet,
  generatePromotionAssets,
  setPromotionAdsChannelToggle,
  syncPromoChannelSpend,
  runPromotionPlaybook,
  testGoogleAdsConnection,
  testLinkedInAdsConnection,
  testMetaAdsConnection,
  updateGoogleAdsCampaignStatus,
  updateLinkedInCampaignStatus,
  updateMetaCampaignStatus,
} from './actions';
import type { AdChannelId } from '@/lib/promotions/channels/types';

type AttributionChannelRow = {
  channel: string;
  spendCents: number;
  impressions: number;
  clicks: number;
  registrations: number;
  revenueCents: number;
  costPerRegistrationCents: number | null;
  roas: number | null;
  hasSpend: boolean;
  spendLabel: string;
  cprLabel: string;
  revenueLabel: string;
  roasLabel: string;
};

type AttributionCampaignRow = {
  key: string;
  channel: string;
  source: string;
  medium: string;
  campaign: string;
  spendCents: number;
  registrations: number;
  costPerRegistrationCents: number | null;
  hasSpend: boolean;
  spendLabel: string;
  cprLabel: string;
  registrationsLabel: string;
};

type AttributionSummary = {
  byChannel: AttributionChannelRow[];
  rows: AttributionCampaignRow[];
  notes: string[];
  totals: {
    spendCents: number;
    registrations: number;
    revenueCents: number;
    costPerRegistrationCents: number | null;
    spendLabel: string;
    cprLabel: string;
    registrationsLabel: string;
  };
};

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

type TargetingRow = {
  channelHint: string;
  audienceSummary: string;
  interests: string[];
  geo?: string[];
  ageRange?: { min: number; max: number };
  exclusions?: string[];
  notes?: string;
};

type ScheduleRow = {
  startAt: string;
  endAt: string;
  timezone: string;
  phases?: Array<{
    name: string;
    startAt: string;
    endAt: string;
    note?: string;
  }>;
  rationale: string;
};

type AssetSetRow = {
  id: string;
  intent: string;
  landingTarget: string;
  channelHint: string;
  copySource: string | null;
  status: string;
  brief?: string | null;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  createdAt: string;
  skillId?: string | null;
  skillName?: string | null;
  targeting?: TargetingRow | null;
  schedule?: ScheduleRow | null;
  variants: VariantRow[];
};

type SkillSummary = {
  id: string;
  name: string;
  description: string;
  category: string;
  defaults: {
    intent: string;
    landingTarget: LandingTarget;
    channelHint: ChannelHint;
    variantCount: number;
    includeCreative: boolean;
  };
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

/** Channel hint only shapes copy/UTMs — selecting one does not publish ads. */
const CHANNEL_OPTIONS: { value: ChannelHint; label: string }[] = [
  { value: 'meta', label: 'Meta (packaging hint only)' },
  { value: 'google', label: 'Google (packaging hint only)' },
  { value: 'linkedin', label: 'LinkedIn (packaging hint only)' },
  { value: 'generic', label: 'Generic / other (packaging hint only)' },
];

type AdsTogglesState = {
  metaAdsEnabled: boolean;
  linkedInAdsEnabled: boolean;
  googleAdsEnabled: boolean;
};

type LinkedInCampaignRow = {
  id: string;
  assetSetId: string | null;
  linkedInCampaignId: string;
  name: string;
  status: string;
  landingUrl: string;
  dailyBudgetAmount: string | null;
  createdAt: string;
  lastError: string | null;
};

function formatWhen(iso: string, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

type MetaCampaignRow = {
  id: string;
  assetSetId: string | null;
  metaCampaignId: string;
  name: string;
  status: string;
  landingUrl: string;
  dailyBudgetAmount: string | null;
  createdAt: string;
  lastError: string | null;
};

type GoogleAdsCampaignRow = {
  id: string;
  assetSetId: string | null;
  googleCampaignId: string;
  name: string;
  status: string;
  landingUrl: string;
  dailyBudgetAmount: string | null;
  createdAt: string;
  lastError: string | null;
  adGroupCount?: number;
  adCount?: number;
};

export function PromotionsClient({
  event,
  adsToggles: initialAdsToggles,
  skills,
  assetSets: initialSets,
  linkedInState: initialLinkedInState,
  linkedInCampaigns: initialCampaigns = [],
  linkedInFlash,
  linkedInMessage,
  metaState: initialMetaState,
  metaCampaigns: initialMetaCampaigns = [],
  metaFlash,
  metaMessage,
  googleAdsState: initialGoogleAdsState = null,
  googleAdsCampaigns: initialGoogleCampaigns = [],
  googleAdsFlash,
  googleAdsMessage,
  attribution: initialAttribution,
}: {
  event: {
    id: string;
    name: string;
    slug: string;
    cfpOpen: boolean;
    ticketSaleOpen: boolean;
  };
  /** Deployment-wide organizer toggles — no credentials. */
  adsToggles: AdsTogglesState;
  skills: SkillSummary[];
  assetSets: AssetSetRow[];
  linkedInState: AdChannelConnectionState | null;
  linkedInCampaigns?: LinkedInCampaignRow[];
  linkedInFlash?: string;
  linkedInMessage?: string;
  metaState: AdChannelConnectionState | null;
  metaCampaigns?: MetaCampaignRow[];
  metaFlash?: string;
  metaMessage?: string;
  googleAdsState?: AdChannelConnectionState | null;
  googleAdsCampaigns?: GoogleAdsCampaignRow[];
  googleAdsFlash?: string;
  googleAdsMessage?: string;
  attribution: AttributionSummary;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [assetSets, setAssetSets] = useState(initialSets);
  const [adsToggles, setAdsToggles] = useState(initialAdsToggles);
  const [linkedInState, setLinkedInState] = useState(initialLinkedInState);
  const [linkedInCampaigns, setLinkedInCampaigns] =
    useState(initialCampaigns);
  const [metaState, setMetaState] = useState(initialMetaState);
  const [metaCampaigns, setMetaCampaigns] = useState(initialMetaCampaigns);
  const [googleAdsState, setGoogleAdsState] = useState(initialGoogleAdsState);
  const [googleAdsCampaigns, setGoogleAdsCampaigns] = useState(
    initialGoogleCampaigns
  );
  const [attribution, setAttribution] = useState(initialAttribution);

  useEffect(() => {
    setAdsToggles(initialAdsToggles);
  }, [initialAdsToggles]);

  useEffect(() => {
    setAttribution(initialAttribution);
  }, [initialAttribution]);

  useEffect(() => {
    setLinkedInState(initialLinkedInState);
  }, [initialLinkedInState]);

  useEffect(() => {
    setLinkedInCampaigns(initialCampaigns);
  }, [initialCampaigns]);

  useEffect(() => {
    setMetaState(initialMetaState);
  }, [initialMetaState]);

  useEffect(() => {
    setMetaCampaigns(initialMetaCampaigns);
  }, [initialMetaCampaigns]);

  useEffect(() => {
    setGoogleAdsState(initialGoogleAdsState);
  }, [initialGoogleAdsState]);

  useEffect(() => {
    setGoogleAdsCampaigns(initialGoogleCampaigns);
  }, [initialGoogleCampaigns]);

  useEffect(() => {
    if (!linkedInFlash) return;
    if (linkedInFlash === 'connected' || linkedInFlash === 'connected_no_account') {
      toast.success(
        linkedInFlash === 'connected_no_account'
          ? 'LinkedIn connected. Set LINKEDIN_AD_ACCOUNT_ID or ensure one ad account is visible.'
          : 'LinkedIn Marketing connected.'
      );
    } else if (linkedInFlash === 'disconnected') {
      toast.message('LinkedIn disconnected.');
    } else if (linkedInFlash === 'not_configured') {
      toast.error(
        'LinkedIn is not configured. Set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET in deployment.'
      );
    } else if (linkedInFlash.startsWith('error')) {
      toast.error(
        linkedInMessage
          ? `LinkedIn error: ${linkedInMessage}`
          : 'LinkedIn OAuth failed.'
      );
    }
  }, [linkedInFlash, linkedInMessage]);

  useEffect(() => {
    if (!metaFlash) return;
    if (
      metaFlash === 'connected' ||
      metaFlash === 'connected_no_account' ||
      metaFlash === 'connected_no_page'
    ) {
      toast.success(
        metaFlash === 'connected_no_account'
          ? 'Meta connected. Set META_ADS_AD_ACCOUNT_ID or ensure one ad account is visible.'
          : metaFlash === 'connected_no_page'
            ? 'Meta connected. Set META_ADS_PAGE_ID for link-ad creatives.'
            : 'Meta Ads connected.'
      );
    } else if (metaFlash === 'disconnected') {
      toast.message('Meta disconnected.');
    } else if (metaFlash === 'not_configured') {
      toast.error(
        'Meta is not configured. Set META_APP_ID and META_APP_SECRET in deployment.'
      );
    } else if (metaFlash.startsWith('error')) {
      toast.error(
        metaMessage ? `Meta error: ${metaMessage}` : 'Meta OAuth failed.'
      );
    }
  }, [metaFlash, metaMessage]);

  useEffect(() => {
    if (!googleAdsFlash) return;
    if (
      googleAdsFlash === 'connected' ||
      googleAdsFlash === 'connected_no_account'
    ) {
      toast.success(
        googleAdsFlash === 'connected_no_account'
          ? 'Google Ads connected. Set GOOGLE_ADS_CUSTOMER_ID or ensure one customer is accessible.'
          : 'Google Ads connected.'
      );
    } else if (googleAdsFlash === 'disconnected') {
      toast.message('Google Ads disconnected.');
    } else if (googleAdsFlash === 'not_configured') {
      toast.error(
        'Google Ads is not configured. Set GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET, and GOOGLE_ADS_DEVELOPER_TOKEN in deployment.'
      );
    } else if (googleAdsFlash.startsWith('error')) {
      toast.error(
        googleAdsMessage
          ? `Google Ads error: ${googleAdsMessage}`
          : 'Google Ads OAuth failed.'
      );
    }
  }, [googleAdsFlash, googleAdsMessage]);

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
  const [playbookChannel, setPlaybookChannel] = useState<ChannelHint | ''>('');

  const selected = useMemo(
    () => assetSets.find((s) => s.id === selectedId) ?? assetSets[0] ?? null,
    [assetSets, selectedId]
  );

  const prependFromResult = (
    assetSetId: string,
    pkg: {
      intent: string | CampaignIntent;
      landingTarget: LandingTarget;
      channelHint: ChannelHint;
      generatedAt: string;
      variants: Array<{
        index: number;
        copy: { headline: string; body: string; cta: string };
        creative: { imageUrl: string | null; provider: string } | null;
        landingUrl: string;
        utm: {
          source: string;
          medium: string;
          campaign: string;
          content?: string;
        };
      }>;
    },
    copySource: string,
    skillMeta?: {
      skillId: string;
      skillName: string;
      targeting?: TargetingRow | null;
      schedule?: ScheduleRow | null;
    }
  ) => {
    const row: AssetSetRow = {
      id: assetSetId,
      intent: String(pkg.intent),
      landingTarget: pkg.landingTarget,
      channelHint: pkg.channelHint,
      copySource,
      status: 'READY',
      utmSource: pkg.variants[0]?.utm.source ?? '',
      utmMedium: pkg.variants[0]?.utm.medium ?? '',
      utmCampaign: pkg.variants[0]?.utm.campaign ?? '',
      createdAt: pkg.generatedAt,
      skillId: skillMeta?.skillId ?? null,
      skillName: skillMeta?.skillName ?? null,
      targeting: skillMeta?.targeting ?? null,
      schedule: skillMeta?.schedule ?? null,
      variants: pkg.variants.map((v) => ({
        id: `${assetSetId}-${v.index}`,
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
    setSelectedId(assetSetId);
  };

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
      prependFromResult(result.assetSetId, result.package, result.copySource);
      router.refresh();
    });
  };

  const handleRunPlaybook = (skillId: string) => {
    startTransition(async () => {
      const result = await runPromotionPlaybook({
        eventId: event.id,
        slug: event.slug,
        skillId,
        channelHint: playbookChannel || undefined,
        includeCreative,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(
        result.skillPack
          ? `Playbook “${result.skillPack.skillName}” ready — pack includes targeting + schedule.`
          : 'Playbook assets generated.'
      );
      prependFromResult(
        result.assetSetId,
        result.package,
        result.copySource,
        result.skillPack
          ? {
              skillId: result.skillPack.skillId,
              skillName: result.skillPack.skillName,
              targeting: result.skillPack.targeting,
              schedule: result.skillPack.schedule,
            }
          : undefined
      );
      router.refresh();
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

  const handleTestLinkedIn = () => {
    startTransition(async () => {
      const result = await testLinkedInAdsConnection();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(result.detail ?? 'LinkedIn connection OK');
    });
  };

  const handleLinkedInStatus = (
    campaignId: string,
    status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT'
  ) => {
    startTransition(async () => {
      const result = await updateLinkedInCampaignStatus({
        eventId: event.id,
        slug: event.slug,
        campaignId,
        status,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setLinkedInCampaigns((prev) =>
        prev.map((c) => (c.id === campaignId ? { ...c, status } : c))
      );
      toast.success(`Campaign set to ${status}`);
      router.refresh();
    });
  };

  const handleTestMeta = () => {
    startTransition(async () => {
      const result = await testMetaAdsConnection();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(result.detail ?? 'Meta connection OK');
    });
  };

  const handleTestGoogleAds = () => {
    startTransition(async () => {
      const result = await testGoogleAdsConnection();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(result.detail ?? 'Google Ads connection OK');
    });
  };

  const handleMetaStatus = (
    campaignId: string,
    status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT'
  ) => {
    startTransition(async () => {
      const result = await updateMetaCampaignStatus({
        eventId: event.id,
        slug: event.slug,
        campaignId,
        status,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setMetaCampaigns((prev) =>
        prev.map((c) => (c.id === campaignId ? { ...c, status } : c))
      );
      toast.success(`Campaign set to ${status}`);
      router.refresh();
    });
  };

  const handleGoogleAdsStatus = (
    campaignId: string,
    status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT'
  ) => {
    startTransition(async () => {
      const result = await updateGoogleAdsCampaignStatus({
        eventId: event.id,
        slug: event.slug,
        campaignId,
        status,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setGoogleAdsCampaigns((prev) =>
        prev.map((c) => (c.id === campaignId ? { ...c, status } : c))
      );
      toast.success(`Google campaign set to ${status}`);
      router.refresh();
    });
  };

  const handleSyncSpend = () => {
    startTransition(async () => {
      const result = await syncPromoChannelSpend({
        eventId: event.id,
        slug: event.slug,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      if (result.written > 0) {
        toast.success(`Synced ${result.written} spend row(s).`);
      } else {
        toast.message(
          result.notes[0] ??
            'No live spend returned. Attributed registrations still show; CPR fills in when insights are available.'
        );
      }
      router.refresh();
    });
  };

  const handleAdsChannelToggle = (channel: AdChannelId, enabled: boolean) => {
    startTransition(async () => {
      const result = await setPromotionAdsChannelToggle({
        eventId: event.id,
        slug: event.slug,
        channel,
        enabled,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setAdsToggles(result.toggles);
      const label =
        channel === 'meta'
          ? 'Meta Ads'
          : channel === 'linkedin'
            ? 'LinkedIn Ads'
            : 'Google Ads';
      toast.success(
        enabled ? `${label} turned on for this site.` : `${label} turned off.`
      );
      router.refresh();
    });
  };

  const linkedInStatusColor =
    linkedInState?.status === 'connected'
      ? 'text-emerald-400'
      : linkedInState?.status === 'error'
        ? 'text-red-400'
        : 'text-amber-300';

  const metaStatusColor =
    metaState?.status === 'connected'
      ? 'text-emerald-400'
      : metaState?.status === 'error'
        ? 'text-red-400'
        : 'text-amber-300';

  const googleAdsStatusColor =
    googleAdsState?.status === 'connected'
      ? 'text-emerald-400'
      : googleAdsState?.status === 'error'
        ? 'text-red-400'
        : 'text-amber-300';

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <div className="flex items-center gap-2 text-purple-300">
          <Megaphone className="size-5" aria-hidden />
          <span className="text-xs font-semibold uppercase tracking-wider">
            Promotions
          </span>
        </div>
        <h1 className="text-2xl font-semibold text-white">
          Ad assets for {event.name}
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
            <strong className="font-medium text-white">What it produces:</strong>{' '}
            downloadable ad asset packages — headlines, body copy, call-to-action
            text, optional image creatives, and landing URLs that already include
            UTM tracking parameters so you can measure registrations later.
          </p>
          <p>
            <strong className="font-medium text-white">
              What this page does not do:
            </strong>{' '}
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
            </strong>{' '}
            export the JSON package (or copy the text and landing links), then
            create and manage campaigns in Meta Ads Manager, Google Ads, or
            LinkedIn Campaign Manager yourself. Keep the UTM-tagged landing
            URLs so paid registrations can be attributed later.
          </p>
        </div>
      </section>

      <section
        className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-4"
        aria-labelledby="paid-promo-roi-heading"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2
              id="paid-promo-roi-heading"
              className="text-sm font-semibold text-white"
            >
              Paid promo ROI (cost per registration)
            </h2>
            <p className="mt-1 max-w-2xl text-xs text-gray-400">
              Last-touch UTM attribution for paid sources/mediums, joined to
              channel spend snapshots. Missing spend still shows attributed
              registrations — CPR appears when insights sync.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSyncSpend}
            disabled={isPending}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
          >
            {isPending ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
            ) : (
              <RefreshCw className="size-3.5" aria-hidden />
            )}
            Refresh spend
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-gray-700 bg-gray-900/50 p-3">
            <p className="text-[10px] uppercase tracking-wider text-gray-500">
              Paid registrations
            </p>
            <p className="mt-1 text-xl font-semibold text-white">
              {attribution.totals.registrationsLabel}
            </p>
          </div>
          <div className="rounded-lg border border-gray-700 bg-gray-900/50 p-3">
            <p className="text-[10px] uppercase tracking-wider text-gray-500">
              Spend (synced)
            </p>
            <p className="mt-1 text-xl font-semibold text-white">
              {attribution.totals.spendLabel}
            </p>
          </div>
          <div className="rounded-lg border border-gray-700 bg-gray-900/50 p-3">
            <p className="text-[10px] uppercase tracking-wider text-gray-500">
              Cost / registration
            </p>
            <p className="mt-1 text-xl font-semibold text-emerald-300">
              {attribution.totals.cprLabel}
            </p>
          </div>
        </div>

        {attribution.byChannel.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full text-left text-xs text-gray-300">
              <thead className="bg-gray-900/80 text-gray-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Channel</th>
                  <th className="px-3 py-2 font-medium">Spend</th>
                  <th className="px-3 py-2 font-medium">Regs</th>
                  <th className="px-3 py-2 font-medium">CPR</th>
                  <th className="px-3 py-2 font-medium">Revenue</th>
                  <th className="px-3 py-2 font-medium">ROAS</th>
                </tr>
              </thead>
              <tbody>
                {attribution.byChannel.map((row) => (
                  <tr key={row.channel} className="border-t border-gray-800">
                    <td className="px-3 py-2 font-medium capitalize text-white">
                      {row.channel}
                    </td>
                    <td className="px-3 py-2">{row.spendLabel}</td>
                    <td className="px-3 py-2">{row.registrations}</td>
                    <td className="px-3 py-2 text-emerald-300">{row.cprLabel}</td>
                    <td className="px-3 py-2">{row.revenueLabel}</td>
                    <td className="px-3 py-2">{row.roasLabel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {attribution.rows.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full text-left text-xs text-gray-300">
              <thead className="bg-gray-900/80 text-gray-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Campaign (UTM)</th>
                  <th className="px-3 py-2 font-medium">Source / medium</th>
                  <th className="px-3 py-2 font-medium">Spend</th>
                  <th className="px-3 py-2 font-medium">Regs</th>
                  <th className="px-3 py-2 font-medium">CPR</th>
                </tr>
              </thead>
              <tbody>
                {attribution.rows.map((row) => (
                  <tr key={row.key} className="border-t border-gray-800">
                    <td className="px-3 py-2">
                      <div className="font-medium text-white">{row.campaign}</div>
                      <div className="text-[10px] capitalize text-gray-500">
                        {row.channel}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      {row.source} / {row.medium}
                    </td>
                    <td className="px-3 py-2">{row.spendLabel}</td>
                    <td className="px-3 py-2">{row.registrationsLabel}</td>
                    <td className="px-3 py-2 text-emerald-300">{row.cprLabel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {attribution.byChannel.length === 0 && attribution.rows.length === 0 && (
          <p className="text-sm text-gray-400">
            No paid-promo attributed registrations yet. Generate assets with
            consistent UTMs and drive traffic — this table fills as people
            register from paid campaigns.
          </p>
        )}

        {attribution.notes.length > 0 && (
          <ul className="space-y-1 text-[11px] text-amber-200/80">
            {attribution.notes.slice(0, 3).map((note) => (
              <li key={note}>· {note}</li>
            ))}
          </ul>
        )}

        <p className="text-[11px] text-gray-500">
          Full export lives under Reports → Paid Promo ROI. Marketing
          Attribution covers all UTM traffic; this view is paid channels only.
        </p>
      </section>

      <section
        className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-3"
        aria-labelledby="meta-ads-heading"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2
              id="meta-ads-heading"
              className="text-sm font-semibold text-white flex items-center gap-2"
            >
              <Link2 className="size-4 text-indigo-400" aria-hidden />
              Meta Ads (Facebook / Instagram)
            </h2>
            <p className={`mt-1 text-sm ${metaStatusColor}`}>
              {(metaState?.status ?? 'unknown').replace(/_/g, ' ')}
              {metaState?.accountLabel
                ? ` · ${metaState.accountLabel}`
                : ''}
            </p>
            <p className="mt-1 max-w-2xl text-xs text-gray-400">
              {metaState?.statusDetail ?? 'Connection state unavailable.'}
            </p>
            {metaState?.missingEnv && metaState.missingEnv.length > 0 && (
              <p className="mt-1 text-xs text-amber-300/90">
                Missing: {metaState.missingEnv.join(', ')}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-sm text-gray-200">
              <input
                type="checkbox"
                role="switch"
                checked={adsToggles.metaAdsEnabled}
                disabled={isPending}
                onChange={(e) =>
                  handleAdsChannelToggle('meta', e.target.checked)
                }
                className="size-4 rounded border-gray-600"
                aria-label="Use Meta Ads account for this site"
              />
              <span>
                {adsToggles.metaAdsEnabled
                  ? 'Account on'
                  : 'Account off'}
              </span>
            </label>
            {metaState?.configured && !metaState.connected && (
              <a
                href={`/api/integrations/meta/connect?eventSlug=${encodeURIComponent(event.slug)}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500"
              >
                <Link2 className="size-3.5" aria-hidden />
                Connect Meta
              </a>
            )}
            {metaState?.connected && (
              <>
                <button
                  type="button"
                  onClick={handleTestMeta}
                  disabled={isPending || !adsToggles.metaAdsEnabled}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  Test connection
                </button>
                <form
                  method="POST"
                  action={`/api/integrations/meta/disconnect?eventSlug=${encodeURIComponent(event.slug)}`}
                >
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700"
                  >
                    <Unlink className="size-3.5" aria-hidden />
                    Disconnect
                  </button>
                </form>
              </>
            )}
            {!metaState?.configured && (
              <span className="text-xs text-gray-500 self-center">
                Set META_APP_ID + META_APP_SECRET (or META_ADS_ACCESS_TOKEN +
                META_ADS_AD_ACCOUNT_ID) in deployment.
              </span>
            )}
          </div>
        </div>
        <p className="text-[11px] text-gray-500">
          Turn the account off to stop ConferenceOS from using it for
          connection tests or campaign status management — credentials stay
          stored until you disconnect. This page does not create Meta
          campaigns; export the asset package and build ads in Meta Ads Manager.
          Meta still needs a Page id for link creatives when used elsewhere.
        </p>

        {metaCampaigns.length > 0 && (
          <div className="mt-3 overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full text-left text-xs text-gray-300">
              <thead className="bg-gray-900/80 text-gray-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Campaign</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Landing (UTM)</th>
                  <th className="px-3 py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {metaCampaigns.map((c) => (
                  <tr key={c.id} className="border-t border-gray-800">
                    <td className="px-3 py-2">
                      <div className="font-medium text-white">{c.name}</div>
                      <div className="text-[10px] text-gray-500">
                        Meta {c.metaCampaignId}
                      </div>
                    </td>
                    <td className="px-3 py-2">{c.status}</td>
                    <td className="px-3 py-2 max-w-[220px]">
                      <a
                        href={c.landingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="break-all text-blue-400 hover:underline"
                      >
                        {c.landingUrl}
                      </a>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          disabled={
                            isPending || !adsToggles.metaAdsEnabled
                          }
                          title={
                            !adsToggles.metaAdsEnabled
                              ? 'Meta Ads is turned off for this site'
                              : undefined
                          }
                          onClick={() => handleMetaStatus(c.id, 'ACTIVE')}
                          className="inline-flex items-center gap-1 rounded border border-gray-600 px-2 py-1 hover:bg-gray-800 disabled:opacity-50"
                        >
                          <Play className="size-3" aria-hidden />
                          Active
                        </button>
                        <button
                          type="button"
                          disabled={
                            isPending || !adsToggles.metaAdsEnabled
                          }
                          title={
                            !adsToggles.metaAdsEnabled
                              ? 'Meta Ads is turned off for this site'
                              : undefined
                          }
                          onClick={() => handleMetaStatus(c.id, 'PAUSED')}
                          className="inline-flex items-center gap-1 rounded border border-gray-600 px-2 py-1 hover:bg-gray-800 disabled:opacity-50"
                        >
                          <Pause className="size-3" aria-hidden />
                          Pause
                        </button>
                      </div>
                      {c.lastError && (
                        <p className="mt-1 text-[10px] text-red-400">
                          {c.lastError}
                        </p>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section
        className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-3"
        aria-labelledby="linkedin-ads-heading"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2
              id="linkedin-ads-heading"
              className="text-sm font-semibold text-white flex items-center gap-2"
            >
              <Link2 className="size-4 text-sky-400" aria-hidden />
              LinkedIn Ads (Campaign Manager)
            </h2>
            <p className={`mt-1 text-sm ${linkedInStatusColor}`}>
              {(linkedInState?.status ?? 'unknown').replace(/_/g, ' ')}
              {linkedInState?.accountLabel
                ? ` · ${linkedInState.accountLabel}`
                : ''}
            </p>
            <p className="mt-1 max-w-2xl text-xs text-gray-400">
              {linkedInState?.statusDetail ??
                'Connection state unavailable.'}
            </p>
            {linkedInState?.missingEnv &&
              linkedInState.missingEnv.length > 0 && (
                <p className="mt-1 text-xs text-amber-300/90">
                  Missing: {linkedInState.missingEnv.join(', ')}
                </p>
              )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-sm text-gray-200">
              <input
                type="checkbox"
                role="switch"
                checked={adsToggles.linkedInAdsEnabled}
                disabled={isPending}
                onChange={(e) =>
                  handleAdsChannelToggle('linkedin', e.target.checked)
                }
                className="size-4 rounded border-gray-600"
                aria-label="Use LinkedIn Ads account for this site"
              />
              <span>
                {adsToggles.linkedInAdsEnabled
                  ? 'Account on'
                  : 'Account off'}
              </span>
            </label>
            {linkedInState?.configured && !linkedInState.connected && (
              <a
                href={`/api/integrations/linkedin/connect?eventSlug=${encodeURIComponent(event.slug)}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500"
              >
                <Link2 className="size-3.5" aria-hidden />
                Connect LinkedIn
              </a>
            )}
            {linkedInState?.connected && (
              <>
                <button
                  type="button"
                  onClick={handleTestLinkedIn}
                  disabled={isPending || !adsToggles.linkedInAdsEnabled}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  Test connection
                </button>
                <form
                  method="POST"
                  action={`/api/integrations/linkedin/disconnect?eventSlug=${encodeURIComponent(event.slug)}`}
                >
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700"
                  >
                    <Unlink className="size-3.5" aria-hidden />
                    Disconnect
                  </button>
                </form>
              </>
            )}
            {!linkedInState?.configured && (
              <span className="text-xs text-gray-500 self-center">
                Set LINKEDIN_CLIENT_ID + LINKEDIN_CLIENT_SECRET (or
                LINKEDIN_ACCESS_TOKEN + LINKEDIN_AD_ACCOUNT_ID) in deployment.
              </span>
            )}
          </div>
        </div>
        <p className="text-[11px] text-gray-500">
          Turn the account off to stop ConferenceOS from using LinkedIn for
          connection tests or campaign status management. This page does not
          create LinkedIn campaigns — export the package and build ads in
          Campaign Manager. LinkedIn tools may not be used to discriminate based
          on personal characteristics such as gender, age, race, or ethnicity.
        </p>

        {linkedInCampaigns.length > 0 && (
          <div className="mt-3 overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full text-left text-xs text-gray-300">
              <thead className="bg-gray-900/80 text-gray-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Campaign</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Landing (UTM)</th>
                  <th className="px-3 py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {linkedInCampaigns.map((c) => (
                  <tr key={c.id} className="border-t border-gray-800">
                    <td className="px-3 py-2">
                      <div className="font-medium text-white">{c.name}</div>
                      <div className="text-[10px] text-gray-500">
                        LI {c.linkedInCampaignId}
                      </div>
                    </td>
                    <td className="px-3 py-2">{c.status}</td>
                    <td className="px-3 py-2 max-w-[220px]">
                      <a
                        href={c.landingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="break-all text-blue-400 hover:underline"
                      >
                        {c.landingUrl}
                      </a>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          disabled={
                            isPending || !adsToggles.linkedInAdsEnabled
                          }
                          title={
                            !adsToggles.linkedInAdsEnabled
                              ? 'LinkedIn Ads is turned off for this site'
                              : undefined
                          }
                          onClick={() => handleLinkedInStatus(c.id, 'ACTIVE')}
                          className="inline-flex items-center gap-1 rounded border border-gray-600 px-2 py-1 hover:bg-gray-800 disabled:opacity-50"
                        >
                          <Play className="size-3" aria-hidden />
                          Active
                        </button>
                        <button
                          type="button"
                          disabled={
                            isPending || !adsToggles.linkedInAdsEnabled
                          }
                          title={
                            !adsToggles.linkedInAdsEnabled
                              ? 'LinkedIn Ads is turned off for this site'
                              : undefined
                          }
                          onClick={() => handleLinkedInStatus(c.id, 'PAUSED')}
                          className="inline-flex items-center gap-1 rounded border border-gray-600 px-2 py-1 hover:bg-gray-800 disabled:opacity-50"
                        >
                          <Pause className="size-3" aria-hidden />
                          Pause
                        </button>
                      </div>
                      {c.lastError && (
                        <p className="mt-1 text-[10px] text-red-400">
                          {c.lastError}
                        </p>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section
        className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-3"
        aria-labelledby="google-ads-heading"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2
              id="google-ads-heading"
              className="text-sm font-semibold text-white flex items-center gap-2"
            >
              <Link2 className="size-4 text-amber-400" aria-hidden />
              Google Ads (Search campaigns)
            </h2>
            <p className={`mt-1 text-sm ${googleAdsStatusColor}`}>
              {(googleAdsState?.status ?? 'unknown').replace(/_/g, ' ')}
              {googleAdsState?.accountLabel
                ? ` · ${googleAdsState.accountLabel}`
                : ''}
            </p>
            <p className="mt-1 max-w-2xl text-xs text-gray-400">
              {googleAdsState?.statusDetail ??
                'Connection state unavailable.'}
            </p>
            {googleAdsState?.missingEnv &&
              googleAdsState.missingEnv.length > 0 && (
                <p className="mt-1 text-xs text-amber-300/90">
                  Missing: {googleAdsState.missingEnv.join(', ')}
                </p>
              )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-sm text-gray-200">
              <input
                type="checkbox"
                role="switch"
                checked={adsToggles.googleAdsEnabled}
                disabled={isPending}
                onChange={(e) =>
                  handleAdsChannelToggle('google', e.target.checked)
                }
                className="size-4 rounded border-gray-600"
                aria-label="Use Google Ads account for this site"
              />
              <span>
                {adsToggles.googleAdsEnabled
                  ? 'Account on'
                  : 'Account off'}
              </span>
            </label>
            {googleAdsState?.configured && !googleAdsState.connected && (
              <a
                href={`/api/integrations/google-ads/connect?eventSlug=${encodeURIComponent(event.slug)}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-500"
              >
                <Link2 className="size-3.5" aria-hidden />
                Connect Google Ads
              </a>
            )}
            {googleAdsState?.connected && (
              <>
                <button
                  type="button"
                  onClick={handleTestGoogleAds}
                  disabled={isPending || !adsToggles.googleAdsEnabled}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  Test connection
                </button>
                <form
                  method="POST"
                  action={`/api/integrations/google-ads/disconnect?eventSlug=${encodeURIComponent(event.slug)}`}
                >
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700"
                  >
                    <Unlink className="size-3.5" aria-hidden />
                    Disconnect
                  </button>
                </form>
              </>
            )}
            {!googleAdsState?.configured && (
              <span className="text-xs text-gray-500 self-center">
                Set GOOGLE_ADS_CLIENT_ID + GOOGLE_ADS_CLIENT_SECRET +
                GOOGLE_ADS_DEVELOPER_TOKEN (or refresh token + customer id) in
                deployment.
              </span>
            )}
          </div>
        </div>
        <p className="text-[11px] text-gray-500">
          Turn the account off to stop ConferenceOS from using Google Ads for
          connection tests or campaign status management. This page does not
          create Google campaigns — export the package and build Search ads in
          Google Ads. Keep package UTMs on final URLs.
        </p>

        {googleAdsCampaigns.length > 0 && (
          <div className="mt-3 overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full text-left text-xs text-gray-300">
              <thead className="bg-gray-900/80 text-gray-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Campaign</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Landing (UTM)</th>
                  <th className="px-3 py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {googleAdsCampaigns.map((c) => (
                  <tr key={c.id} className="border-t border-gray-800">
                    <td className="px-3 py-2">
                      <div className="font-medium text-white">{c.name}</div>
                      <div className="text-[10px] text-gray-500">
                        GA {c.googleCampaignId}
                        {typeof c.adGroupCount === 'number'
                          ? ` · ${c.adGroupCount} ad group(s)`
                          : ''}
                        {typeof c.adCount === 'number'
                          ? ` · ${c.adCount} ad(s)`
                          : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2">{c.status}</td>
                    <td className="px-3 py-2 max-w-[220px]">
                      <a
                        href={c.landingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="break-all text-blue-400 hover:underline"
                      >
                        {c.landingUrl}
                      </a>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          disabled={
                            isPending || !adsToggles.googleAdsEnabled
                          }
                          title={
                            !adsToggles.googleAdsEnabled
                              ? 'Google Ads is turned off for this site'
                              : undefined
                          }
                          onClick={() => handleGoogleAdsStatus(c.id, 'ACTIVE')}
                          className="inline-flex items-center gap-1 rounded border border-gray-600 px-2 py-1 hover:bg-gray-800 disabled:opacity-50"
                        >
                          <Play className="size-3" aria-hidden />
                          Active
                        </button>
                        <button
                          type="button"
                          disabled={
                            isPending || !adsToggles.googleAdsEnabled
                          }
                          title={
                            !adsToggles.googleAdsEnabled
                              ? 'Google Ads is turned off for this site'
                              : undefined
                          }
                          onClick={() => handleGoogleAdsStatus(c.id, 'PAUSED')}
                          className="inline-flex items-center gap-1 rounded border border-gray-600 px-2 py-1 hover:bg-gray-800 disabled:opacity-50"
                        >
                          <Pause className="size-3" aria-hidden />
                          Pause
                        </button>
                      </div>
                      {c.lastError && (
                        <p className="mt-1 text-[10px] text-red-400">
                          {c.lastError}
                        </p>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-purple-500/30 bg-purple-950/20 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <BookOpen className="size-4 text-purple-300" aria-hidden />
              Playbooks (skills library)
            </h2>
            <p className="mt-1 text-xs text-gray-400 max-w-2xl">
              Conference-agnostic playbooks driven by this event&apos;s dates,
              speakers, tickets, tracks, and sponsors. Each run stores a
              channel-ready skill pack with UTM-tagged destinations.
            </p>
          </div>
          <label className="block space-y-1 text-xs text-gray-300">
            <span>Channel packaging hint (optional — does not publish)</span>
            <select
              value={playbookChannel}
              onChange={(e) =>
                setPlaybookChannel(e.target.value as ChannelHint | '')
              }
              className="block w-full min-w-[12rem] rounded-lg border border-gray-600 bg-gray-900 px-3 py-1.5 text-sm text-white"
            >
              <option value="">Use playbook default</option>
              {CHANNEL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {skills.map((skill) => (
            <li
              key={skill.id}
              className="flex flex-col rounded-lg border border-gray-700 bg-gray-900/50 p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-medium text-white">{skill.name}</h3>
                <span className="shrink-0 rounded bg-purple-900/50 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-purple-200">
                  {skill.category}
                </span>
              </div>
              <p className="mt-1 flex-1 text-xs text-gray-400">
                {skill.description}
              </p>
              <p className="mt-2 text-[11px] text-gray-500">
                {intentLabel(skill.defaults.intent)} ·{' '}
                {skill.defaults.landingTarget} · {skill.defaults.channelHint} ·{' '}
                {skill.defaults.variantCount} variants
              </p>
              <button
                type="button"
                onClick={() => handleRunPlaybook(skill.id)}
                disabled={isPending}
                className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-purple-500 disabled:opacity-50"
              >
                {isPending ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                ) : (
                  <Sparkles className="size-3.5" aria-hidden />
                )}
                Run playbook
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-4">
        <h2 className="text-sm font-semibold text-white flex items-center gap-2">
          <Sparkles className="size-4 text-purple-400" aria-hidden />
          Generate single-intent variants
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
            <span className="text-gray-300">
              Channel packaging hint (does not publish)
            </span>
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
              No assets yet. Run a playbook or generate a set above.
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
                    <div className="font-medium">
                      {set.skillName ?? intentLabel(set.intent)}
                    </div>
                    <div className="text-xs text-gray-400">
                      {set.skillId ? 'playbook · ' : ''}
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
              Run a playbook or generate assets to preview headlines, CTAs,
              creatives, targeting, schedule, and UTM-tagged landing links.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-white">
                    {selected.skillName ?? intentLabel(selected.intent)}
                  </h2>
                  <p className="text-xs text-gray-400">
                    utm_source={selected.utmSource} · utm_medium=
                    {selected.utmMedium} · utm_campaign={selected.utmCampaign}
                    {selected.copySource
                      ? ` · copy: ${selected.copySource}`
                      : ''}
                    {selected.skillId ? ` · skill: ${selected.skillId}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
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

              {(selected.targeting || selected.schedule) && (
                <div className="grid gap-3 md:grid-cols-2">
                  {selected.targeting && (
                    <div className="rounded-xl border border-gray-700 bg-gray-900/50 p-4 space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                        Targeting suggestion
                      </h3>
                      <p className="text-sm text-white">
                        {selected.targeting.audienceSummary}
                      </p>
                      <p className="text-xs text-gray-400">
                        Channel: {selected.targeting.channelHint}
                        {selected.targeting.ageRange
                          ? ` · ages ${selected.targeting.ageRange.min}–${selected.targeting.ageRange.max}`
                          : ''}
                      </p>
                      {selected.targeting.geo &&
                        selected.targeting.geo.length > 0 && (
                          <p className="text-xs text-gray-400">
                            Geo: {selected.targeting.geo.join(' · ')}
                          </p>
                        )}
                      <p className="text-xs text-gray-400">
                        Interests: {selected.targeting.interests.join(', ')}
                      </p>
                      {selected.targeting.notes && (
                        <p className="text-xs text-gray-500">
                          {selected.targeting.notes}
                        </p>
                      )}
                    </div>
                  )}
                  {selected.schedule && (
                    <div className="rounded-xl border border-gray-700 bg-gray-900/50 p-4 space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                        Suggested schedule
                      </h3>
                      <p className="text-sm text-white">
                        {formatWhen(
                          selected.schedule.startAt,
                          selected.schedule.timezone
                        )}{' '}
                        →{' '}
                        {formatWhen(
                          selected.schedule.endAt,
                          selected.schedule.timezone
                        )}{' '}
                        <span className="text-gray-400">
                          ({selected.schedule.timezone})
                        </span>
                      </p>
                      <p className="text-xs text-gray-400">
                        {selected.schedule.rationale}
                      </p>
                      {selected.schedule.phases &&
                        selected.schedule.phases.length > 0 && (
                          <ul className="space-y-1 text-xs text-gray-400">
                            {selected.schedule.phases.map((phase) => (
                              <li key={phase.name}>
                                <span className="text-gray-200">
                                  {phase.name}
                                </span>
                                : {formatWhen(phase.startAt)} –{' '}
                                {formatWhen(phase.endAt)}
                                {phase.note ? ` — ${phase.note}` : ''}
                              </li>
                            ))}
                          </ul>
                        )}
                    </div>
                  )}
                </div>
              )}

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
