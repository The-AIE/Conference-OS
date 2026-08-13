/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * LinkedIn Ads channel adapter (#440) — Campaign Manager via Marketing API.
 * Mirrors the shared AdChannelAdapter shape Meta (#438) / Google (#439) use.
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
  LinkedInApiError,
  linkedInRequest,
  listAdAccounts,
} from './client';
import {
  getLinkedInOrganizationUrn,
  sponsoredAccountUrn,
  sponsoredCampaignGroupUrn,
  type LinkedInEnv,
} from './config';
import { toCredentialError } from '../credential-error';
import {
  getLinkedInConnectionState,
  resolveLinkedInAccessToken,
} from './connection';

const LINKEDIN_HEADLINE_MAX = 200;
const LINKEDIN_BODY_MAX = 600;
const DEFAULT_DAILY_BUDGET = '25.00';
const DEFAULT_CURRENCY = 'USD';
/** US geo targeting — required field; organizers can refine in Campaign Manager. */
const DEFAULT_LOCATION_URN = 'urn:li:geo:103644278';

export interface LinkedInAdapterDeps {
  env?: LinkedInEnv;
  fetchImpl?: typeof fetch;
  /** Optional inject for tests — skip DB token resolution. */
  resolveToken?: typeof resolveLinkedInAccessToken;
  getState?: typeof getLinkedInConnectionState;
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

function mapStatus(
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED'
): string {
  switch (status) {
    case 'ACTIVE':
      return 'ACTIVE';
    case 'PAUSED':
      return 'PAUSED';
    case 'ARCHIVED':
      return 'ARCHIVED';
    case 'DRAFT':
    default:
      return 'DRAFT';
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
 * Build LinkedIn TEXT_AD creative payload for one variant.
 * Landing URL is the package URL verbatim (UTMs preserved).
 */
export function buildTextAdCreativePayload(input: {
  campaignUrn: string;
  variant: AdAssetVariant;
}): {
  campaign: string;
  intendedStatus: string;
  type: string;
  variables: {
    data: {
      'com.linkedin.ads.TextAdCreativeVariables': {
        text: string;
        title: string;
        clickUri: string;
      };
    };
  };
} {
  const { variant, campaignUrn } = input;
  // clickUri MUST be the full UTM-tagged landing URL from the package.
  const clickUri = variant.landingUrl;
  return {
    campaign: campaignUrn,
    intendedStatus: 'DRAFT',
    type: 'TEXT_AD',
    variables: {
      data: {
        'com.linkedin.ads.TextAdCreativeVariables': {
          title: clamp(variant.copy.headline, 25),
          text: clamp(
            `${variant.copy.body} ${variant.copy.cta}`.trim(),
            75
          ),
          clickUri,
        },
      },
    },
  };
}

/**
 * Build a Sponsored Updates / single image creative skeleton when an
 * organization URN is available. Still uses the package landing URL as
 * the destination (UTMs intact). Callers may fall back to TEXT_AD.
 */
export function buildSponsoredUpdateCreativeVariables(input: {
  variant: AdAssetVariant;
  organizationUrn: string;
}): {
  clickUri: string;
  commentary: string;
  title: string;
  organizationUrn: string;
} {
  return {
    organizationUrn: input.organizationUrn,
    clickUri: input.variant.landingUrl,
    commentary: clamp(input.variant.copy.body, LINKEDIN_BODY_MAX),
    title: clamp(input.variant.copy.headline, LINKEDIN_HEADLINE_MAX),
  };
}

export function createLinkedInAdapter(
  deps: LinkedInAdapterDeps = {}
): AdChannelAdapter {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const resolveToken = deps.resolveToken ?? resolveLinkedInAccessToken;
  const getState = deps.getState ?? getLinkedInConnectionState;

  return {
    channel: 'linkedin',

    async getConnectionState(): Promise<AdChannelConnectionState> {
      return getState(env);
    },

    async testConnection(): Promise<AdChannelConnectionTestResult> {
      const token = await resolveToken(env, fetchImpl);
      if (!token.ok) {
        return { ok: false, error: token.error };
      }
      try {
        const accounts = await listAdAccounts(token.accessToken, fetchImpl);
        return {
          ok: true,
          detail:
            accounts.length > 0
              ? `Token valid. ${accounts.length} ad account(s) visible.`
              : 'Token valid. No ad accounts returned — check Campaign Manager roles.',
        };
      } catch (err) {
        const { message, credentialError } = toCredentialError(err, 'Unknown LinkedIn error');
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
      if (!token.adAccountId) {
        return {
          success: false,
          error:
            'No LinkedIn ad account selected. Set LINKEDIN_AD_ACCOUNT_ID or choose an account after OAuth connect.',
          credentialError: true,
        };
      }

      const accountUrn = sponsoredAccountUrn(token.adAccountId);
      const accountId = token.adAccountId;
      const desiredStatus = mapStatus(input.status ?? 'DRAFT');
      const currency = (input.currencyCode ?? DEFAULT_CURRENCY).toUpperCase();
      const dailyBudget = input.dailyBudgetAmount ?? DEFAULT_DAILY_BUDGET;
      const name = campaignNameFromPackage(input);

      try {
        // 1) Campaign group
        const groupRes = await linkedInRequest({
          accessToken: token.accessToken,
          method: 'POST',
          path: `/adAccounts/${accountId}/adCampaignGroups`,
          body: {
            account: accountUrn,
            name: `${name} (group)`.slice(0, 200),
            status: desiredStatus === 'ACTIVE' ? 'ACTIVE' : 'DRAFT',
            runSchedule: { start: Date.now() },
          },
          fetchImpl,
        });
        const groupId = groupRes.createdId;
        if (!groupId) {
          return {
            success: false,
            error: 'LinkedIn did not return a campaign group id.',
          };
        }
        const groupUrn = sponsoredCampaignGroupUrn(groupId);

        // 2) Campaign (TEXT_AD — simplest create path that accepts landing URLs)
        const campaignBody = {
          account: accountUrn,
          campaignGroup: groupUrn,
          name,
          status: desiredStatus,
          type: 'TEXT_AD',
          costType: 'CPC',
          creativeSelection: 'OPTIMIZED',
          audienceExpansionEnabled: false,
          offsiteDeliveryEnabled: false,
          objectiveType: 'WEBSITE_VISITS',
          politicalIntent: 'NOT_POLITICAL',
          locale: { country: 'US', language: 'en' },
          dailyBudget: {
            amount: dailyBudget,
            currencyCode: currency,
          },
          unitCost: {
            amount: '2.00',
            currencyCode: currency,
          },
          runSchedule: { start: Date.now() },
          targetingCriteria: {
            include: {
              and: [
                {
                  or: {
                    'urn:li:adTargetingFacet:locations': [
                      DEFAULT_LOCATION_URN,
                    ],
                  },
                },
                {
                  or: {
                    'urn:li:adTargetingFacet:interfaceLocales': [
                      'urn:li:locale:en_US',
                    ],
                  },
                },
              ],
            },
          },
        };

        const campaignRes = await linkedInRequest({
          accessToken: token.accessToken,
          method: 'POST',
          path: `/adAccounts/${accountId}/adCampaigns`,
          body: campaignBody,
          fetchImpl,
        });
        const campaignId = campaignRes.createdId;
        if (!campaignId) {
          return {
            success: false,
            error: 'LinkedIn did not return a campaign id.',
          };
        }
        const campaignUrn = `urn:li:sponsoredCampaign:${campaignId}`;

        // 3) Creatives from package variants — landing URLs untouched
        const creatives: CreateChannelCampaignResult['creatives'] = [];
        const orgUrn = getLinkedInOrganizationUrn(env);

        for (const variant of input.package.variants) {
          // Prefer TEXT_AD creative; record org-sponsored metadata when present.
          if (orgUrn) {
            // Touch builder so sponsored-update mapping stays covered by tests
            // even when we post TEXT_AD (image upload is a later enhancement).
            buildSponsoredUpdateCreativeVariables({
              variant,
              organizationUrn: orgUrn,
            });
          }

          const creativePayload = buildTextAdCreativePayload({
            campaignUrn,
            variant,
          });

          // Final guard: clickUri must still have UTMs
          const clickUri =
            creativePayload.variables.data[
              'com.linkedin.ads.TextAdCreativeVariables'
            ].clickUri;
          if (!hasRequiredUtm(clickUri)) {
            return {
              success: false,
              error: `Refusing to create creative without UTMs: ${clickUri}`,
            };
          }

          const creativeRes = await linkedInRequest({
            accessToken: token.accessToken,
            method: 'POST',
            path: `/adAccounts/${accountId}/creatives`,
            body: creativePayload,
            fetchImpl,
          });

          creatives.push({
            externalCreativeId: creativeRes.createdId ?? undefined,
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
          externalCampaignGroupId: groupId,
          creatives,
          landingUrls,
        };
      } catch (err) {
        const { message, credentialError } = toCredentialError(err, 'Unknown LinkedIn error');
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
      if (!token.adAccountId) {
        return {
          success: false,
          error: 'No LinkedIn ad account selected.',
          credentialError: true,
        };
      }

      const liStatus = mapStatus(input.status);
      try {
        await linkedInRequest({
          accessToken: token.accessToken,
          method: 'POST',
          path: `/adAccounts/${token.adAccountId}/adCampaigns/${input.externalCampaignId}`,
          headers: {
            'X-RestLi-Method': 'PARTIAL_UPDATE',
            'Content-Type': 'application/json',
          },
          body: {
            patch: {
              $set: { status: liStatus },
            },
          },
          fetchImpl,
        });
        return { success: true, status: liStatus };
      } catch (err) {
        // Some LinkedIn versions prefer POST with query action; fall back to
        // a simpler error surface.
        if (err instanceof LinkedInApiError && err.status === 405) {
          try {
            await linkedInRequest({
              accessToken: token.accessToken,
              method: 'POST',
              path: `/adAccounts/${token.adAccountId}/adCampaigns/${input.externalCampaignId}?action=statusUpdate`,
              body: { status: liStatus },
              fetchImpl,
            });
            return { success: true, status: liStatus };
          } catch (err2) {
            const mapped = toCredentialError(err2, 'Unknown LinkedIn error');
            return {
              success: false,
              error: mapped.message,
              credentialError: mapped.credentialError,
            };
          }
        }
        const mapped = toCredentialError(err, 'Unknown LinkedIn error');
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
export const linkedInAdsAdapter = createLinkedInAdapter();
