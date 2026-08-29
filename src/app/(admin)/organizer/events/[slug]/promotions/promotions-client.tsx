"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { CampaignLandingPagesSection } from "./components/campaign-landing-pages-section";
import { GoogleAdsSection } from "./components/google-ads-section";
import { LinkedInAdsSection } from "./components/linkedin-ads-section";
import { MetaAdsSection } from "./components/meta-ads-section";
import { PaidPromoRoiSection } from "./components/paid-promo-roi-section";
import { PromotionAssetBrowser } from "./components/promotion-asset-browser";
import { PromotionGeneratorSection } from "./components/promotion-generator-section";
import { PromotionPlaybooksSection } from "./components/promotion-playbooks-section";
import { PromotionsOverviewSection } from "./components/promotions-overview-section";
import type { PromotionsClientProps } from "./promotions-client-types";
import {
  DEFAULT_DAILY_BUDGET,
  usePromotionsController,
} from "./use-promotions-controller";

export function PromotionsClient(props: PromotionsClientProps) {
  const controller = usePromotionsController(props);

  return (
    <div className="space-y-8">
      <PromotionsOverviewSection eventName={props.event.name} />

      <PaidPromoRoiSection
        attribution={controller.attribution}
        isPending={controller.isPending}
        onSyncSpend={controller.handleSyncSpend}
      />

      <CampaignLandingPagesSection
        eventId={props.event.id}
        eventSlug={props.event.slug}
        pages={props.campaignPages}
        assetSets={controller.assetSets.map((set) => ({
          id: set.id,
          utmCampaign: set.utmCampaign,
          intent: set.intent,
        }))}
      />

      <MetaAdsSection
        eventSlug={props.event.slug}
        adsToggles={controller.adsToggles}
        state={controller.metaState}
        campaigns={controller.metaCampaigns}
        statusColor={controller.metaStatusColor}
        isPending={controller.isPending}
        onToggle={(enabled) =>
          controller.handleAdsChannelToggle("meta", enabled)
        }
        onTest={controller.handleTestMeta}
        onStatus={controller.handleMetaStatus}
      />

      <LinkedInAdsSection
        eventSlug={props.event.slug}
        adsToggles={controller.adsToggles}
        state={controller.linkedInState}
        campaigns={controller.linkedInCampaigns}
        statusColor={controller.linkedInStatusColor}
        isPending={controller.isPending}
        onToggle={(enabled) =>
          controller.handleAdsChannelToggle("linkedin", enabled)
        }
        onTest={controller.handleTestLinkedIn}
        onStatus={controller.handleLinkedInStatus}
      />

      <GoogleAdsSection
        eventSlug={props.event.slug}
        adsToggles={controller.adsToggles}
        state={controller.googleAdsState}
        campaigns={controller.googleAdsCampaigns}
        statusColor={controller.googleAdsStatusColor}
        isPending={controller.isPending}
        onToggle={(enabled) =>
          controller.handleAdsChannelToggle("google", enabled)
        }
        onTest={controller.handleTestGoogleAds}
        onStatus={controller.handleGoogleAdsStatus}
      />

      <PromotionPlaybooksSection
        skills={props.skills}
        playbookChannel={controller.playbookChannel}
        isPending={controller.isPending}
        onPlaybookChannelChange={controller.setPlaybookChannel}
        onRunPlaybook={controller.handleRunPlaybook}
      />

      <PromotionGeneratorSection
        intent={controller.intent}
        landingTarget={controller.landingTarget}
        channelHint={controller.channelHint}
        count={controller.count}
        brief={controller.brief}
        includeCreative={controller.includeCreative}
        isPending={controller.isPending}
        onIntentChange={controller.setIntent}
        onLandingTargetChange={controller.setLandingTarget}
        onChannelHintChange={controller.setChannelHint}
        onCountChange={controller.setCount}
        onBriefChange={controller.setBrief}
        onIncludeCreativeChange={controller.setIncludeCreative}
        onGenerate={controller.handleGenerate}
      />

      <PromotionAssetBrowser
        assetSets={controller.assetSets}
        selected={controller.selected}
        isPending={controller.isPending}
        launchChannels={controller.launchChannels}
        defaultDailyBudget={DEFAULT_DAILY_BUDGET}
        onSelect={controller.setSelectedId}
        onExport={controller.handleExport}
        onDelete={controller.handleDelete}
        onCopyText={controller.copyText}
        onLaunch={controller.handleLaunchPaidCampaign}
      />
    </div>
  );
}
