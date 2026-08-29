"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type {
  CampaignIntent,
  ChannelHint,
  LandingTarget,
} from "@/lib/promotions/types";
import type { AdChannelId } from "@/lib/promotions/channels/types";
import {
  deletePromotionAssetSet,
  exportPromotionAssetSet,
  generatePromotionAssets,
  pushAssetSetToGoogleAds,
  pushAssetSetToLinkedIn,
  pushAssetSetToMeta,
  runPromotionPlaybook,
  setPromotionAdsChannelToggle,
  syncPromoChannelSpend,
  testGoogleAdsConnection,
  testLinkedInAdsConnection,
  testMetaAdsConnection,
  updateGoogleAdsCampaignStatus,
  updateLinkedInCampaignStatus,
  updateMetaCampaignStatus,
} from "./actions";

/** Matches the server-side launch/reactivation fallback exactly (#1684). */
export const DEFAULT_DAILY_BUDGET = "25.00";
import type {
  AssetSetRow,
  CampaignStatus,
  GeneratedAssetPackage,
  PromotionsClientProps,
  ScheduleRow,
  TargetingRow,
} from "./promotions-client-types";

export function usePromotionsController({
  event,
  adsToggles: initialAdsToggles,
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
}: PromotionsClientProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [assetSets, setAssetSets] = useState(initialSets);
  const [adsToggles, setAdsToggles] = useState(initialAdsToggles);
  const [linkedInState, setLinkedInState] = useState(initialLinkedInState);
  const [linkedInCampaigns, setLinkedInCampaigns] = useState(initialCampaigns);
  const [metaState, setMetaState] = useState(initialMetaState);
  const [metaCampaigns, setMetaCampaigns] = useState(initialMetaCampaigns);
  const [googleAdsState, setGoogleAdsState] = useState(initialGoogleAdsState);
  const [googleAdsCampaigns, setGoogleAdsCampaigns] = useState(
    initialGoogleCampaigns,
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
    if (
      linkedInFlash === "connected" ||
      linkedInFlash === "connected_no_account"
    ) {
      toast.success(
        linkedInFlash === "connected_no_account"
          ? "LinkedIn connected. Set LINKEDIN_AD_ACCOUNT_ID or ensure one ad account is visible."
          : "LinkedIn Marketing connected.",
      );
    } else if (linkedInFlash === "disconnected") {
      toast.message("LinkedIn disconnected.");
    } else if (linkedInFlash === "not_configured") {
      toast.error(
        "LinkedIn is not configured. Set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET in deployment.",
      );
    } else if (linkedInFlash.startsWith("error")) {
      toast.error(
        linkedInMessage
          ? `LinkedIn error: ${linkedInMessage}`
          : "LinkedIn OAuth failed.",
      );
    }
  }, [linkedInFlash, linkedInMessage]);

  useEffect(() => {
    if (!metaFlash) return;
    if (
      metaFlash === "connected" ||
      metaFlash === "connected_no_account" ||
      metaFlash === "connected_no_page"
    ) {
      toast.success(
        metaFlash === "connected_no_account"
          ? "Meta connected. Set META_ADS_AD_ACCOUNT_ID or ensure one ad account is visible."
          : metaFlash === "connected_no_page"
            ? "Meta connected. Set META_ADS_PAGE_ID for link-ad creatives."
            : "Meta Ads connected.",
      );
    } else if (metaFlash === "disconnected") {
      toast.message("Meta disconnected.");
    } else if (metaFlash === "not_configured") {
      toast.error(
        "Meta is not configured. Set META_APP_ID and META_APP_SECRET in deployment.",
      );
    } else if (metaFlash.startsWith("error")) {
      toast.error(
        metaMessage ? `Meta error: ${metaMessage}` : "Meta OAuth failed.",
      );
    }
  }, [metaFlash, metaMessage]);

  useEffect(() => {
    if (!googleAdsFlash) return;
    if (
      googleAdsFlash === "connected" ||
      googleAdsFlash === "connected_no_account"
    ) {
      toast.success(
        googleAdsFlash === "connected_no_account"
          ? "Google Ads connected. Set GOOGLE_ADS_CUSTOMER_ID or ensure one customer is accessible."
          : "Google Ads connected.",
      );
    } else if (googleAdsFlash === "disconnected") {
      toast.message("Google Ads disconnected.");
    } else if (googleAdsFlash === "not_configured") {
      toast.error(
        "Google Ads is not configured. Set GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET, and GOOGLE_ADS_DEVELOPER_TOKEN in deployment.",
      );
    } else if (googleAdsFlash.startsWith("error")) {
      toast.error(
        googleAdsMessage
          ? `Google Ads error: ${googleAdsMessage}`
          : "Google Ads OAuth failed.",
      );
    }
  }, [googleAdsFlash, googleAdsMessage]);

  const defaultLanding: LandingTarget = event.ticketSaleOpen
    ? "register"
    : event.cfpOpen
      ? "cfp"
      : "event";

  const [intent, setIntent] = useState<CampaignIntent>("early_bird");
  const [landingTarget, setLandingTarget] =
    useState<LandingTarget>(defaultLanding);
  const [channelHint, setChannelHint] = useState<ChannelHint>("meta");
  const [count, setCount] = useState(3);
  const [brief, setBrief] = useState("");
  const [includeCreative, setIncludeCreative] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSets[0]?.id ?? null,
  );
  const [playbookChannel, setPlaybookChannel] = useState<ChannelHint | "">("");

  const selected = useMemo(
    () => assetSets.find((s) => s.id === selectedId) ?? assetSets[0] ?? null,
    [assetSets, selectedId],
  );

  const prependFromResult = (
    assetSetId: string,
    pkg: GeneratedAssetPackage,
    copySource: string,
    skillMeta?: {
      skillId: string;
      skillName: string;
      targeting?: TargetingRow | null;
      schedule?: ScheduleRow | null;
    },
  ) => {
    const row: AssetSetRow = {
      id: assetSetId,
      intent: String(pkg.intent),
      landingTarget: pkg.landingTarget,
      channelHint: pkg.channelHint,
      copySource,
      status: "READY",
      utmSource: pkg.variants[0]?.utm.source ?? "",
      utmMedium: pkg.variants[0]?.utm.medium ?? "",
      utmCampaign: pkg.variants[0]?.utm.campaign ?? "",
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
        result.copySource === "llm"
          ? "Ad assets generated (AI copy + creative)."
          : "Ad assets generated (template copy — set ANTHROPIC_API_KEY for AI voice).",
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
          : "Playbook assets generated.",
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
          : undefined,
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
      const blob = new Blob([result.json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = result.filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Exported channel-ready JSON package.");
    });
  };

  const handleDelete = (assetSetId: string) => {
    if (!confirm("Delete this ad asset set? This cannot be undone.")) return;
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
      toast.success("Deleted.");
      router.refresh();
    });
  };

  // #1684: launching a paid campaign from a generated asset set. Restored
  // after the #1688 refactor dropped the launch flow entirely (round-3
  // review finding on #1690) — confirmation names the budget before the
  // transition starts, and confirmedBudget must equal what the server
  // resolves or the launch is rejected.
  const handleLaunchPaidCampaign = (
    channel: "meta" | "linkedin" | "google",
    assetSetId: string,
  ) => {
    const dailyBudget = DEFAULT_DAILY_BUDGET;
    const label =
      channel === "meta"
        ? "Meta"
        : channel === "linkedin"
          ? "LinkedIn"
          : "Google Ads";
    if (
      !confirm(
        `Launch this ${label} campaign with a daily budget of $${dailyBudget}? This will create a paid campaign.`,
      )
    ) {
      return;
    }
    startTransition(async () => {
      const payload = {
        eventId: event.id,
        slug: event.slug,
        assetSetId,
        dailyBudgetAmount: dailyBudget,
        confirmedBudget: dailyBudget,
      };
      const result =
        channel === "meta"
          ? await pushAssetSetToMeta(payload)
          : channel === "linkedin"
            ? await pushAssetSetToLinkedIn(payload)
            : await pushAssetSetToGoogleAds(payload);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`${label} campaign created.`);
      router.refresh();
    });
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
    } catch {
      toast.error("Could not copy");
    }
  };

  const handleTestLinkedIn = () => {
    startTransition(async () => {
      const result = await testLinkedInAdsConnection();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(result.detail ?? "LinkedIn connection OK");
    });
  };

  // #1684: activating spend requires a per-launch confirmation naming the
  // budget; the server compares confirmedBudget to the campaign row and
  // rejects on mismatch, so this value must be what the operator saw.
  // Fallback mirrors the server's ('25.00') exactly.
  const confirmSpend = (
    dailyBudgetAmount: string | null | undefined,
    channelLabel: string,
  ): string | null => {
    const budget = dailyBudgetAmount ?? "25.00";
    if (
      !confirm(
        `Resume ${channelLabel} paid delivery at $${budget}/day? This spends real ad budget.`,
      )
    ) {
      return null;
    }
    return budget;
  };

  const handleLinkedInStatus = (campaignId: string, status: CampaignStatus) => {
    let confirmedBudget: string | undefined;
    if (status === "ACTIVE") {
      const budget = confirmSpend(
        linkedInCampaigns.find((c) => c.id === campaignId)?.dailyBudgetAmount,
        "LinkedIn",
      );
      if (budget === null) return;
      confirmedBudget = budget;
    }
    startTransition(async () => {
      const result = await updateLinkedInCampaignStatus({
        eventId: event.id,
        slug: event.slug,
        campaignId,
        status,
        confirmedBudget,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setLinkedInCampaigns((prev) =>
        prev.map((c) => (c.id === campaignId ? { ...c, status } : c)),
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
      toast.success(result.detail ?? "Meta connection OK");
    });
  };

  const handleTestGoogleAds = () => {
    startTransition(async () => {
      const result = await testGoogleAdsConnection();
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(result.detail ?? "Google Ads connection OK");
    });
  };

  const handleMetaStatus = (campaignId: string, status: CampaignStatus) => {
    let confirmedBudget: string | undefined;
    if (status === "ACTIVE") {
      const budget = confirmSpend(
        metaCampaigns.find((c) => c.id === campaignId)?.dailyBudgetAmount,
        "Meta",
      );
      if (budget === null) return;
      confirmedBudget = budget;
    }
    startTransition(async () => {
      const result = await updateMetaCampaignStatus({
        eventId: event.id,
        slug: event.slug,
        campaignId,
        status,
        confirmedBudget,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setMetaCampaigns((prev) =>
        prev.map((c) => (c.id === campaignId ? { ...c, status } : c)),
      );
      toast.success(`Campaign set to ${status}`);
      router.refresh();
    });
  };

  const handleGoogleAdsStatus = (
    campaignId: string,
    status: CampaignStatus,
  ) => {
    let confirmedBudget: string | undefined;
    if (status === "ACTIVE") {
      const budget = confirmSpend(
        googleAdsCampaigns.find((c) => c.id === campaignId)?.dailyBudgetAmount,
        "Google Ads",
      );
      if (budget === null) return;
      confirmedBudget = budget;
    }
    startTransition(async () => {
      const result = await updateGoogleAdsCampaignStatus({
        eventId: event.id,
        slug: event.slug,
        campaignId,
        status,
        confirmedBudget,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setGoogleAdsCampaigns((prev) =>
        prev.map((c) => (c.id === campaignId ? { ...c, status } : c)),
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
            "No live spend returned. Attributed registrations still show; CPR fills in when insights are available.",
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
        channel === "meta"
          ? "Meta Ads"
          : channel === "linkedin"
            ? "LinkedIn Ads"
            : "Google Ads";
      toast.success(
        enabled ? `${label} turned on for this site.` : `${label} turned off.`,
      );
      router.refresh();
    });
  };

  const linkedInStatusColor =
    linkedInState?.status === "connected"
      ? "text-emerald-400"
      : linkedInState?.status === "error"
        ? "text-red-400"
        : "text-amber-300";

  const metaStatusColor =
    metaState?.status === "connected"
      ? "text-emerald-400"
      : metaState?.status === "error"
        ? "text-red-400"
        : "text-amber-300";

  const googleAdsStatusColor =
    googleAdsState?.status === "connected"
      ? "text-emerald-400"
      : googleAdsState?.status === "error"
        ? "text-red-400"
        : "text-amber-300";

  // Which channels can launch a paid campaign right now (#1684): the
  // channel toggle is on AND the connection is live. Drives the launch
  // buttons in PromotionAssetBrowser.
  const launchChannels = {
    meta: Boolean(adsToggles.metaAdsEnabled && metaState?.connected),
    linkedin: Boolean(adsToggles.linkedInAdsEnabled && linkedInState?.connected),
    google: Boolean(adsToggles.googleAdsEnabled && googleAdsState?.connected),
  };

  return {
    adsToggles,
    assetSets,
    attribution,
    brief,
    channelHint,
    copyText,
    count,
    googleAdsCampaigns,
    handleLaunchPaidCampaign,
    launchChannels,
    googleAdsState,
    googleAdsStatusColor,
    handleAdsChannelToggle,
    handleDelete,
    handleExport,
    handleGenerate,
    handleGoogleAdsStatus,
    handleLinkedInStatus,
    handleMetaStatus,
    handleRunPlaybook,
    handleSyncSpend,
    handleTestGoogleAds,
    handleTestLinkedIn,
    handleTestMeta,
    includeCreative,
    intent,
    isPending,
    landingTarget,
    linkedInCampaigns,
    linkedInState,
    linkedInStatusColor,
    metaCampaigns,
    metaState,
    metaStatusColor,
    playbookChannel,
    selected,
    setBrief,
    setChannelHint,
    setCount,
    setIncludeCreative,
    setIntent,
    setLandingTarget,
    setPlaybookChannel,
    setSelectedId,
  };
}

export type PromotionsController = ReturnType<typeof usePromotionsController>;
