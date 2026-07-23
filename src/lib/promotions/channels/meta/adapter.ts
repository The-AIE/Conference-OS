/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Meta Ads channel adapter (#438) — Marketing API via Graph REST.
 * Implements the shared AdChannelAdapter shape used by LinkedIn (#440).
 */

import type { AdAssetPackage, AdAssetVariant } from '../../types';
import { hasRequiredUtm } from '../../utm';
import {
  assertLandingUrlsKeepUtms,
  type AdChannelAdapter,
  type AdChannelConnectionState,
  type AdChannelConnectionTestResult,
  type CreateChannelCampaignInput,
  type CreateChannelCampaignResult,
  type UpdateChannelCampaignStatusResult,
} from '../types';
import { listMetaAdAccounts, metaRequest } from './client';
import {
  dailyBudgetToMinorUnits,
  normalizeMetaAdAccountId,
  type MetaEnv,
} from './config';
import {
  getMetaConnectionState,
  resolveMetaAccessToken,
  toMetaCredentialError,
} from './connection';

const DEFAULT_DAILY_BUDGET = '25.00';
const DEFAULT_CURRENCY = 'USD';
const DEFAULT_COUNTRIES = ['US'];

export interface MetaAdapterDeps {
  env?: MetaEnv;
  fetchImpl?: typeof fetch;
  /** Optional inject for tests — skip DB token resolution. */
  resolveToken?: typeof resolveMetaAccessToken;
  getState?: typeof getMetaConnectionState;
}

function campaignNameFromPackage(input: CreateChannelCampaignInput): string {
  if (input.name?.trim()) return input.name.trim().slice(0, 200);
  const intent = String(input.package.intent).replace(/_/g, ' ');
  return `${input.event.name} — ${intent} (ConferenceOS)`.slice(0, 200);
}

/**
 * Map ConferenceOS lifecycle status → Meta effective_status / status values.
 * Meta has no DRAFT — use PAUSED for draft-like create.
 */
function mapMetaStatus(
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED'
): 'ACTIVE' | 'PAUSED' | 'ARCHIVED' {
  switch (status) {
    case 'ACTIVE':
      return 'ACTIVE';
    case 'ARCHIVED':
      return 'ARCHIVED';
    case 'DRAFT':
    case 'PAUSED':
    default:
      return 'PAUSED';
  }
}

function validatePackageLandings(
  pkg: AdAssetPackage
): { ok: true; urls: string[] } | { ok: false; error: string } {
  if (!pkg.variants.length) {
    return { ok: false, error: 'Asset package has no variants.' };
  }
  const urls = pkg.variants.map((v) => v.landingUrl);
  for (const url of urls) {
    if (!hasRequiredUtm(url)) {
      return {
        ok: false,
        error: `Variant landing URL missing required UTMs: ${url}`,
      };
    }
  }
  const utmCheck = assertLandingUrlsKeepUtms(urls);
  if (!utmCheck.ok) return utmCheck;
  return { ok: true, urls };
}

/**
 * Build Meta link_data object_story_spec for a package variant.
 * Landing URL is the package URL verbatim (UTMs preserved).
 */
export function buildMetaLinkAdCreativePayload(input: {
  pageId: string;
  variant: AdAssetVariant;
  name?: string;
}): {
  name: string;
  object_story_spec: {
    page_id: string;
    link_data: {
      message: string;
      link: string;
      name: string;
      description: string;
      call_to_action: {
        type: string;
        value: { link: string };
      };
      picture?: string;
    };
  };
} {
  const { variant, pageId } = input;
  const link = variant.landingUrl;
  const linkData: {
    message: string;
    link: string;
    name: string;
    description: string;
    call_to_action: { type: string; value: { link: string } };
    picture?: string;
  } = {
    message: variant.copy.body,
    link,
    name: variant.copy.headline,
    description: variant.copy.cta,
    call_to_action: {
      type: 'LEARN_MORE',
      value: { link },
    },
  };
  if (variant.creative?.imageUrl?.trim().startsWith('http')) {
    linkData.picture = variant.creative.imageUrl.trim();
  }

  return {
    name:
      input.name?.trim() ||
      `${variant.copy.headline} · v${variant.index + 1}`.slice(0, 200),
    object_story_spec: {
      page_id: pageId,
      link_data: linkData,
    },
  };
}

export function createMetaAdapter(deps: MetaAdapterDeps = {}): AdChannelAdapter {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const resolveToken = deps.resolveToken ?? resolveMetaAccessToken;
  const getState = deps.getState ?? getMetaConnectionState;

  return {
    channel: 'meta',

    async getConnectionState(): Promise<AdChannelConnectionState> {
      return getState(env);
    },

    async testConnection(): Promise<AdChannelConnectionTestResult> {
      const token = await resolveToken(env);
      if (!token.ok) {
        return { ok: false, error: token.error };
      }
      try {
        if (token.adAccountId) {
          const accountId = normalizeMetaAdAccountId(token.adAccountId);
          const res = await metaRequest<{
            id?: string;
            name?: string;
            currency?: string;
          }>({
            accessToken: token.accessToken,
            path: `/${accountId}`,
            params: { fields: 'id,name,account_status,currency' },
            fetchImpl,
          });
          const name = res.data?.name?.trim();
          const currency = res.data?.currency?.trim();
          return {
            ok: true,
            detail: [
              name ? `Ad account: ${name}` : `Ad account: ${accountId}`,
              currency ? `Currency: ${currency}` : null,
              token.pageId
                ? `Page ${token.pageId} ready for creatives.`
                : 'Set META_ADS_PAGE_ID to create link-ad creatives.',
            ]
              .filter(Boolean)
              .join(' · '),
          };
        }

        const accounts = await listMetaAdAccounts(token.accessToken, fetchImpl);
        return {
          ok: true,
          detail:
            accounts.length > 0
              ? `Token valid. ${accounts.length} ad account(s) visible.`
              : 'Token valid. No ad accounts returned — check Business Manager roles.',
        };
      } catch (err) {
        const { message, credentialError } = toMetaCredentialError(err);
        return {
          ok: false,
          error: credentialError ? `Credential error: ${message}` : message,
        };
      }
    },

    async createCampaignFromPackage(
      input: CreateChannelCampaignInput
    ): Promise<CreateChannelCampaignResult> {
      const landings = validatePackageLandings(input.package);
      if (!landings.ok) {
        return { success: false, error: landings.error };
      }

      const token = await resolveToken(env);
      if (!token.ok) {
        return {
          success: false,
          error: token.error,
          credentialError: true,
        };
      }
      if (!token.adAccountId) {
        return {
          success: false,
          error:
            'No Meta ad account selected. Set META_ADS_AD_ACCOUNT_ID or choose an account after OAuth connect.',
          credentialError: true,
        };
      }
      if (!token.pageId) {
        return {
          success: false,
          error:
            'META_ADS_PAGE_ID is required to create link-ad creatives. Set the Facebook/Instagram Page id in deployment or after OAuth.',
          credentialError: true,
        };
      }

      const accountId = normalizeMetaAdAccountId(token.adAccountId);
      const pageId = token.pageId;
      const desiredStatus = mapMetaStatus(input.status ?? 'DRAFT');
      const dailyBudget = dailyBudgetToMinorUnits(
        input.dailyBudgetAmount ?? DEFAULT_DAILY_BUDGET
      );
      const name = campaignNameFromPackage(input);

      try {
        // 1) Campaign
        const campaignRes = await metaRequest<{ id?: string }>({
          accessToken: token.accessToken,
          method: 'POST',
          path: `/${accountId}/campaigns`,
          body: {
            name,
            objective: 'OUTCOME_TRAFFIC',
            status: desiredStatus,
            special_ad_categories: [],
            buying_type: 'AUCTION',
          },
          fetchImpl,
        });
        const campaignId = campaignRes.data?.id;
        if (!campaignId) {
          return {
            success: false,
            error: 'Meta did not return a campaign id.',
          };
        }

        // 2) Ad set
        const adSetName = `${name} · ad set`.slice(0, 200);
        const adSetRes = await metaRequest<{ id?: string }>({
          accessToken: token.accessToken,
          method: 'POST',
          path: `/${accountId}/adsets`,
          body: {
            name: adSetName,
            campaign_id: campaignId,
            billing_event: 'IMPRESSIONS',
            optimization_goal: 'LINK_CLICKS',
            bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
            daily_budget: String(dailyBudget),
            targeting: {
              geo_locations: { countries: DEFAULT_COUNTRIES },
            },
            status: desiredStatus,
          },
          fetchImpl,
        });
        const adSetId = adSetRes.data?.id;
        if (!adSetId) {
          return {
            success: false,
            externalCampaignId: campaignId,
            error: 'Meta did not return an ad set id.',
          };
        }

        // 3) Creatives + ads from package variants — landing URLs untouched
        const creatives: CreateChannelCampaignResult['creatives'] = [];

        for (const variant of input.package.variants) {
          const creativePayload = buildMetaLinkAdCreativePayload({
            pageId,
            variant,
          });

          // Final guard: link must still have UTMs
          const link = creativePayload.object_story_spec.link_data.link;
          if (!hasRequiredUtm(link)) {
            return {
              success: false,
              externalCampaignId: campaignId,
              externalCampaignGroupId: adSetId,
              error: `Refusing to create creative without UTMs: ${link}`,
            };
          }

          const creativeRes = await metaRequest<{ id?: string }>({
            accessToken: token.accessToken,
            method: 'POST',
            path: `/${accountId}/adcreatives`,
            body: creativePayload,
            fetchImpl,
          });
          const creativeId = creativeRes.data?.id;
          if (!creativeId) {
            return {
              success: false,
              externalCampaignId: campaignId,
              externalCampaignGroupId: adSetId,
              error: 'Meta did not return a creative id.',
            };
          }

          const adRes = await metaRequest<{ id?: string }>({
            accessToken: token.accessToken,
            method: 'POST',
            path: `/${accountId}/ads`,
            body: {
              name: `${name} · v${variant.index + 1}`.slice(0, 200),
              adset_id: adSetId,
              creative: { creative_id: creativeId },
              status: desiredStatus,
            },
            fetchImpl,
          });

          creatives.push({
            externalCreativeId: adRes.data?.id
              ? `${creativeId}/${adRes.data.id}`
              : creativeId,
            landingUrl: variant.landingUrl,
            headline: variant.copy.headline,
            variantIndex: variant.index,
          });
        }

        const landingUrls = creatives.map((c) => c.landingUrl);
        const utmCheck = assertLandingUrlsKeepUtms(landingUrls);
        if (!utmCheck.ok) {
          return { success: false, error: utmCheck.error };
        }

        // Currency is informational for the local ledger only.
        void DEFAULT_CURRENCY;

        return {
          success: true,
          externalCampaignId: campaignId,
          // Reuse campaign-group field for Meta ad set id (local ledger).
          externalCampaignGroupId: adSetId,
          creatives,
          landingUrls,
        };
      } catch (err) {
        const { message, credentialError } = toMetaCredentialError(err);
        return {
          success: false,
          error: message,
          credentialError,
        };
      }
    },

    async updateCampaignStatus(input: {
      externalCampaignId: string;
      status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT';
    }): Promise<UpdateChannelCampaignStatusResult> {
      const token = await resolveToken(env);
      if (!token.ok) {
        return {
          success: false,
          error: token.error,
          credentialError: true,
        };
      }

      const metaStatus = mapMetaStatus(input.status);
      try {
        await metaRequest({
          accessToken: token.accessToken,
          method: 'POST',
          path: `/${input.externalCampaignId}`,
          body: { status: metaStatus },
          fetchImpl,
        });
        return { success: true, status: metaStatus };
      } catch (err) {
        const mapped = toMetaCredentialError(err);
        return {
          success: false,
          error: mapped.message,
          credentialError: mapped.credentialError,
        };
      }
    },
  };
}

/** Default singleton for server actions / routes. */
export const metaAdsAdapter = createMetaAdapter();
