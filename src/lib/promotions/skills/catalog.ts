/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Starter promotion playbooks (#437). Conference-agnostic; driven by
 * SkillEventContext (dates, speakers, tickets, tracks, sponsors).
 *
 * To add a skill: define a PromotionSkill object and append it to
 * STARTER_PROMOTION_SKILLS — no changes to the runner shell required.
 */

import type { PromotionSkill, SkillEventContext } from './types';
import {
  earlyBirdSchedule,
  lastChanceSchedule,
  speakerAnnouncementSchedule,
  sponsorThankYouSchedule,
  trackSpotlightSchedule,
} from './schedule';
import {
  earlyBirdTargeting,
  lastChanceTargeting,
  speakerAnnouncementTargeting,
  sponsorThankYouTargeting,
  trackSpotlightTargeting,
} from './targeting';

function speakerList(event: SkillEventContext, max = 4): string {
  const names = (event.speakers ?? [])
    .map((s) => (s.title ? `${s.name} (${s.title})` : s.name))
    .filter(Boolean)
    .slice(0, max);
  return names.length > 0 ? names.join('; ') : 'featured practitioners';
}

function trackList(event: SkillEventContext, max = 4): string {
  const names = (event.tracks ?? [])
    .map((t) => t.name)
    .filter(Boolean)
    .slice(0, max);
  return names.length > 0 ? names.join(', ') : 'core program tracks';
}

function sponsorList(event: SkillEventContext, max = 5): string {
  const names = (event.sponsors ?? [])
    .map((s) =>
      s.tierName ? `${s.companyName} (${s.tierName})` : s.companyName
    )
    .filter(Boolean)
    .slice(0, max);
  return names.length > 0 ? names.join('; ') : 'event partners';
}

export const earlyBirdSkill: PromotionSkill = {
  id: 'early-bird',
  name: 'Early-bird push',
  description:
    'Drive early registration with savings-led copy, conversion creative, and a flight that ends before the rate expires.',
  category: 'Conversion',
  defaults: {
    intent: 'early_bird',
    landingTarget: 'register',
    channelHint: 'meta',
    variantCount: 3,
    includeCreative: true,
  },
  buildBrief: (event) => {
    const tickets = event.ticketSummary
      ? `Ticket ladder: ${event.ticketSummary}.`
      : 'Emphasize locking the early rate before prices rise.';
    return [
      'Playbook: early-bird push.',
      tickets,
      'Lead with concrete savings and a clear deadline tone without hype words.',
    ].join(' ');
  },
  buildTargeting: earlyBirdTargeting,
  buildSchedule: earlyBirdSchedule,
};

export const speakerAnnouncementSkill: PromotionSkill = {
  id: 'speaker-announcement',
  name: 'Speaker announcement',
  description:
    'Announce the lineup with practitioner-led copy and affinity targeting around named speakers.',
  category: 'Awareness',
  defaults: {
    intent: 'speaker_announcement',
    landingTarget: 'event',
    channelHint: 'linkedin',
    variantCount: 3,
    includeCreative: true,
  },
  buildBrief: (event) =>
    [
      'Playbook: speaker announcement.',
      `Highlight speakers: ${speakerList(event)}.`,
      'Tone: operators teaching operators — name real people when available.',
    ].join(' '),
  buildTargeting: speakerAnnouncementTargeting,
  buildSchedule: speakerAnnouncementSchedule,
};

export const trackSpotlightSkill: PromotionSkill = {
  id: 'track-spotlight',
  name: 'Track spotlight',
  description:
    'Feature one or more program tracks so undecided registrants pick a path and buy.',
  category: 'Mid-funnel',
  defaults: {
    intent: 'track_spotlight',
    landingTarget: 'event',
    channelHint: 'meta',
    variantCount: 3,
    includeCreative: true,
  },
  buildBrief: (event) =>
    [
      'Playbook: track spotlight.',
      `Feature tracks: ${trackList(event)}.`,
      'Show what someone will learn in that track; CTA to explore the schedule / register.',
    ].join(' '),
  buildTargeting: trackSpotlightTargeting,
  buildSchedule: trackSpotlightSchedule,
};

export const sponsorThankYouSkill: PromotionSkill = {
  id: 'sponsor-thank-you',
  name: 'Sponsor thank-you',
  description:
    'Public thank-you and social proof for partners — soft CTA to the event home.',
  category: 'Partnership',
  defaults: {
    intent: 'sponsor_thank_you',
    landingTarget: 'event',
    channelHint: 'linkedin',
    variantCount: 2,
    includeCreative: true,
  },
  buildBrief: (event) =>
    [
      'Playbook: sponsor thank-you.',
      `Thank partners: ${sponsorList(event)}.`,
      'Grateful, specific, non-salesy; mention partnership value for the community.',
    ].join(' '),
  buildTargeting: sponsorThankYouTargeting,
  buildSchedule: sponsorThankYouSchedule,
};

export const lastChanceSkill: PromotionSkill = {
  id: 'last-chance',
  name: 'Last-chance / registration close',
  description:
    'Final-week urgency for remaining seats with retargeting-friendly variants.',
  category: 'Conversion',
  defaults: {
    intent: 'last_chance',
    landingTarget: 'register',
    channelHint: 'meta',
    variantCount: 3,
    includeCreative: true,
  },
  buildBrief: (event) => {
    const tickets = event.ticketSummary
      ? `Remaining inventory framing uses: ${event.ticketSummary}.`
      : 'Emphasize final window without false scarcity claims.';
    return [
      'Playbook: last-chance / registration close.',
      tickets,
      'Urgency without hype; practical AI for people who ship.',
    ].join(' ');
  },
  buildTargeting: lastChanceTargeting,
  buildSchedule: lastChanceSchedule,
};

/** Built-in playbooks shipped with #437. Order is UI display order. */
export const STARTER_PROMOTION_SKILLS: PromotionSkill[] = [
  earlyBirdSkill,
  speakerAnnouncementSkill,
  trackSpotlightSkill,
  sponsorThankYouSkill,
  lastChanceSkill,
];
