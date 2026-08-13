/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Google Ads channel adapter (#439) — campaigns, ad groups, and ads via REST.
 * Mirrors the shared AdChannelAdapter shape LinkedIn (#440) / Meta use.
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
import {
  googleAdsRequest,
  listAccessibleCustomers,
  resourceIdFromName,
  resolveDeveloperToken,
} from './client';
import {
  customerResourceName,
  dollarsToMicros,
  type GoogleAdsEnv,
} from './config';
import { toCredentialError } from '../credential-error';
import {
  getGoogleAdsConnectionState,
  resolveGoogleAdsAccessToken,
} from './connection';

const DEFAULT_DAILY_BUDGET = '25.00';
const HEADLINE_MAX = 30;
const DESCRIPTION_MAX = 90;

export interface GoogleAdsAdapterDeps {
  env?: GoogleAdsEnv;
  fetchImpl?: typeof fetch;
  resolveToken?: typeof resolveGoogleAdsAccessToken;
  getState?: typeof getGoogleAdsConnectionState;
}

function clamp(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1).trimEnd()}…`;
}

function campaignNameFromPackage(
  input: CreateChannelCampaignInput
): string {
  if (input.name?.trim()) return input.name.trim().slice(0, 200);
  const intent = String(input.package.intent).replace(/_/g, ' ');
  return `${input.event.name} — ${intent} (ConferenceOS)`.slice(0, 200);
}

/**
 * Map ConferenceOS lifecycle status → Google Ads status.
 * Google has no DRAFT for campaigns; DRAFT → PAUSED (safe default).
 */
export function mapToGoogleStatus(
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED'
): 'ENABLED' | 'PAUSED' | 'REMOVED' {
  switch (status) {
    case 'ACTIVE':
      return 'ENABLED';
    case 'ARCHIVED':
      return 'REMOVED';
    case 'PAUSED':
    case 'DRAFT':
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
 * Build Responsive Search Ad mutate operation for one variant.
 * finalUrls MUST be the package landing URL verbatim (UTMs preserved).
 */
export function buildResponsiveSearchAdOperation(input: {
  customerId: string;
  adGroupResourceName: string;
  variant: AdAssetVariant;
  status?: 'ENABLED' | 'PAUSED';
}): {
  create: {
    adGroup: string;
    status: string;
    ad: {
      finalUrls: string[];
      responsiveSearchAd: {
        headlines: Array<{ text: string }>;
        descriptions: Array<{ text: string }>;
      };
    };
  };
} {
  const { variant, adGroupResourceName } = input;
  const finalUrl = variant.landingUrl;
  const headline = clamp(variant.copy.headline, HEADLINE_MAX);
  const cta = clamp(variant.copy.cta || 'Learn more', HEADLINE_MAX);
  const eventHint = clamp(
    variant.copy.headline.split(/\s+/).slice(0, 4).join(' ') || 'Register',
    HEADLINE_MAX
  );
  const description = clamp(
    `${variant.copy.body} ${variant.copy.cta}`.trim(),
    DESCRIPTION_MAX
  );
  const description2 = clamp(variant.copy.body, DESCRIPTION_MAX);

  return {
    create: {
      adGroup: adGroupResourceName,
      status: input.status ?? 'PAUSED',
      ad: {
        // UTM-tagged landing from package — never strip query params.
        finalUrls: [finalUrl],
        responsiveSearchAd: {
          headlines: [
            { text: headline || 'Register now' },
            { text: cta || 'Get tickets' },
            { text: eventHint || 'Conference' },
          ],
          descriptions: [
            { text: description || 'Join us.' },
            { text: description2 || description || 'Learn more.' },
          ],
        },
      },
    },
  };
}

export function createGoogleAdsAdapter(
  deps: GoogleAdsAdapterDeps = {}
): AdChannelAdapter {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const resolveToken = deps.resolveToken ?? resolveGoogleAdsAccessToken;
  const getState = deps.getState ?? getGoogleAdsConnectionState;

  return {
    channel: 'google',

    async getConnectionState(): Promise<AdChannelConnectionState> {
      return getState(env);
    },

    async testConnection(): Promise<AdChannelConnectionTestResult> {
      const token = await resolveToken(env, fetchImpl);
      if (!token.ok) {
        return { ok: false, error: token.error };
      }
      const developerToken = resolveDeveloperToken(env);
      if (!developerToken) {
        return {
          ok: false,
          error: 'GOOGLE_ADS_DEVELOPER_TOKEN is not configured.',
        };
      }
      try {
        const names = await listAccessibleCustomers(
          token.accessToken,
          developerToken,
          fetchImpl
        );
        return {
          ok: true,
          detail:
            names.length > 0
              ? `Token valid. ${names.length} accessible customer(s).`
              : 'Token valid. No accessible customers — check Google Ads access.',
        };
      } catch (err) {
        const { message, credentialError } = toCredentialError(err, 'Unknown Google Ads error');
        return {
          ok: false,
          error: credentialError
            ? `Credential error: ${message}`
            : message,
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

      const token = await resolveToken(env, fetchImpl);
      if (!token.ok) {
        return {
          success: false,
          error: token.error,
          credentialError: true,
        };
      }
      if (!token.customerId) {
        return {
          success: false,
          error:
            'No Google Ads customer selected. Set GOOGLE_ADS_CUSTOMER_ID or choose a customer after OAuth connect.',
          credentialError: true,
        };
      }

      const developerToken = resolveDeveloperToken(env);
      if (!developerToken) {
        return {
          success: false,
          error: 'GOOGLE_ADS_DEVELOPER_TOKEN is not configured.',
          credentialError: true,
        };
      }

      const customerId = token.customerId;
      const customer = customerResourceName(customerId);
      const googleStatus = mapToGoogleStatus(input.status ?? 'DRAFT');
      const dailyBudget = input.dailyBudgetAmount ?? DEFAULT_DAILY_BUDGET;
      const name = campaignNameFromPackage(input);
      const loginCustomerId = token.loginCustomerId;

      try {
        // 1) Campaign budget
        const budgetRes = await googleAdsRequest<{
          results?: Array<{ resourceName?: string }>;
        }>({
          accessToken: token.accessToken,
          developerToken,
          loginCustomerId,
          method: 'POST',
          path: `/${customer}/campaignBudgets:mutate`,
          body: {
            operations: [
              {
                create: {
                  name: `${name} budget`.slice(0, 200),
                  amountMicros: dollarsToMicros(dailyBudget),
                  deliveryMethod: 'STANDARD',
                  explicitlyShared: false,
                },
              },
            ],
          },
          fetchImpl,
        });
        const budgetResourceName = budgetRes.data?.results?.[0]?.resourceName;
        const budgetId = resourceIdFromName(budgetResourceName);
        if (!budgetResourceName || !budgetId) {
          return {
            success: false,
            error: 'Google Ads did not return a campaign budget id.',
          };
        }

        // 2) Campaign (Search)
        const campaignRes = await googleAdsRequest<{
          results?: Array<{ resourceName?: string }>;
        }>({
          accessToken: token.accessToken,
          developerToken,
          loginCustomerId,
          method: 'POST',
          path: `/${customer}/campaigns:mutate`,
          body: {
            operations: [
              {
                create: {
                  name,
                  status: googleStatus,
                  advertisingChannelType: 'SEARCH',
                  campaignBudget: budgetResourceName,
                  // Network: Search only (safe default for RSA landing URLs)
                  networkSettings: {
                    targetGoogleSearch: true,
                    targetSearchNetwork: false,
                    targetContentNetwork: false,
                    targetPartnerSearchNetwork: false,
                  },
                  // Required for create in recent API versions
                  containsEuPoliticalAdvertising:
                    'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
                },
              },
            ],
          },
          fetchImpl,
        });
        const campaignResourceName =
          campaignRes.data?.results?.[0]?.resourceName;
        const campaignId = resourceIdFromName(campaignResourceName);
        if (!campaignResourceName || !campaignId) {
          return {
            success: false,
            error: 'Google Ads did not return a campaign id.',
          };
        }

        // 3) Ad group
        const adGroupName = `${name} — ad group`.slice(0, 200);
        const adGroupRes = await googleAdsRequest<{
          results?: Array<{ resourceName?: string }>;
        }>({
          accessToken: token.accessToken,
          developerToken,
          loginCustomerId,
          method: 'POST',
          path: `/${customer}/adGroups:mutate`,
          body: {
            operations: [
              {
                create: {
                  name: adGroupName,
                  campaign: campaignResourceName,
                  status: googleStatus,
                  type: 'SEARCH_STANDARD',
                },
              },
            ],
          },
          fetchImpl,
        });
        const adGroupResourceName =
          adGroupRes.data?.results?.[0]?.resourceName;
        const adGroupId = resourceIdFromName(adGroupResourceName);
        if (!adGroupResourceName || !adGroupId) {
          return {
            success: false,
            error: 'Google Ads did not return an ad group id.',
          };
        }

        // 4) Ads (RSA) from package variants — landing URLs untouched
        const creatives: CreateChannelCampaignResult['creatives'] = [];
        for (const variant of input.package.variants) {
          const op = buildResponsiveSearchAdOperation({
            customerId,
            adGroupResourceName,
            variant,
            status: googleStatus === 'ENABLED' ? 'ENABLED' : 'PAUSED',
          });

          const finalUrl = op.create.ad.finalUrls[0];
          if (!hasRequiredUtm(finalUrl)) {
            return {
              success: false,
              error: `Refusing to create ad without UTMs: ${finalUrl}`,
            };
          }

          const adRes = await googleAdsRequest<{
            results?: Array<{ resourceName?: string }>;
          }>({
            accessToken: token.accessToken,
            developerToken,
            loginCustomerId,
            method: 'POST',
            path: `/${customer}/adGroupAds:mutate`,
            body: { operations: [op] },
            fetchImpl,
          });

          const adResourceName = adRes.data?.results?.[0]?.resourceName;
          // adGroupAds resource names end with ~adId; extract last segment.
          let externalCreativeId: string | undefined;
          if (adResourceName) {
            const m = adResourceName.match(/~(\d+)\s*$/);
            externalCreativeId = m ? m[1] : resourceIdFromName(adResourceName) ?? undefined;
          }

          creatives.push({
            externalCreativeId,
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

        return {
          success: true,
          externalCampaignId: campaignId,
          // Reuse group slot for ad group id (adapter interface parity).
          externalCampaignGroupId: adGroupId,
          creatives,
          landingUrls,
        };
      } catch (err) {
        const { message, credentialError } = toCredentialError(err, 'Unknown Google Ads error');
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
      const token = await resolveToken(env, fetchImpl);
      if (!token.ok) {
        return {
          success: false,
          error: token.error,
          credentialError: true,
        };
      }
      if (!token.customerId) {
        return {
          success: false,
          error: 'No Google Ads customer selected.',
          credentialError: true,
        };
      }
      const developerToken = resolveDeveloperToken(env);
      if (!developerToken) {
        return {
          success: false,
          error: 'GOOGLE_ADS_DEVELOPER_TOKEN is not configured.',
          credentialError: true,
        };
      }

      const googleStatus = mapToGoogleStatus(input.status);
      const customer = customerResourceName(token.customerId);
      const resourceName = `${customer}/campaigns/${input.externalCampaignId}`;

      try {
        await googleAdsRequest({
          accessToken: token.accessToken,
          developerToken,
          loginCustomerId: token.loginCustomerId,
          method: 'POST',
          path: `/${customer}/campaigns:mutate`,
          body: {
            operations: [
              {
                update: {
                  resourceName,
                  status: googleStatus,
                },
                updateMask: 'status',
              },
            ],
          },
          fetchImpl,
        });
        return { success: true, status: input.status };
      } catch (err) {
        const mapped = toCredentialError(err, 'Unknown Google Ads error');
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
export const googleAdsAdapter = createGoogleAdsAdapter();
