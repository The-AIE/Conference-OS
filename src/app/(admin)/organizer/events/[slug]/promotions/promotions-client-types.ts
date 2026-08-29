/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  CAMPAIGN_INTENTS,
  intentLabel,
  type CampaignIntent,
  type ChannelHint,
  type LandingTarget,
} from "@/lib/promotions/types";
import type { AdChannelConnectionState } from "@/lib/promotions/channels/types";
import type { CampaignLandingSections } from "@/lib/campaign-landing-page";

export type PromotionsEvent = {
  id: string;
  name: string;
  slug: string;
  cfpOpen: boolean;
  ticketSaleOpen: boolean;
};

export type AttributionChannelRow = {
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

export type AttributionCampaignRow = {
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

export type CampaignPageRollupRow = {
  pageId: string;
  slug: string;
  title: string;
  utmCampaignDefault: string | null;
  registrations: number;
  clickIdRegistrations: number;
};

export type CampaignLandingPageRow = {
  id: string;
  slug: string;
  title: string;
  audienceLabel: string;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  utmCampaignDefault: string | null;
  adAssetSetId: string | null;
  sections: CampaignLandingSections;
  updatedAt: string;
};

export type AttributionSummary = {
  byChannel: AttributionChannelRow[];
  rows: AttributionCampaignRow[];
  campaignPages: CampaignPageRollupRow[];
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

export type VariantRow = {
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

export type TargetingRow = {
  channelHint: string;
  audienceSummary: string;
  interests: string[];
  geo?: string[];
  ageRange?: { min: number; max: number };
  exclusions?: string[];
  notes?: string;
};

export type ScheduleRow = {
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

export type AssetSetRow = {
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

export type SkillSummary = {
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

export type AdsTogglesState = {
  metaAdsEnabled: boolean;
  linkedInAdsEnabled: boolean;
  googleAdsEnabled: boolean;
};

export type LinkedInCampaignRow = {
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

export type MetaCampaignRow = {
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

export type GoogleAdsCampaignRow = {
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

export type PromotionsClientProps = {
  event: PromotionsEvent;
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
  campaignPages: CampaignLandingPageRow[];
};

export type CampaignStatus = "ACTIVE" | "PAUSED" | "ARCHIVED" | "DRAFT";

export const INTENT_OPTIONS: { value: CampaignIntent; label: string }[] =
  CAMPAIGN_INTENTS.map((value) => ({
    value,
    label: intentLabel(value),
  }));

export const LANDING_OPTIONS: { value: LandingTarget; label: string }[] = [
  { value: "register", label: "Registration" },
  { value: "cfp", label: "CFP" },
  { value: "event", label: "Event home" },
];

/** Channel hint only shapes copy/UTMs — selecting one does not publish ads. */
export const CHANNEL_OPTIONS: { value: ChannelHint; label: string }[] = [
  { value: "meta", label: "Meta (packaging hint only)" },
  { value: "google", label: "Google (packaging hint only)" },
  { value: "linkedin", label: "LinkedIn (packaging hint only)" },
  { value: "generic", label: "Generic / other (packaging hint only)" },
];

export type GeneratedAssetPackage = {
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
};
