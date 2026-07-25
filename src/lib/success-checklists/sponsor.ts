/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  finalizeChecklist,
  presentText,
  type SuccessChecklist,
  type SuccessChecklistItem,
} from './types';

export type SponsorSuccessInput = {
  eventSponsorId: string;
  eventSlug?: string | null;
  sponsor: {
    companyName: string | null;
    logoUrl: string | null;
  };
  /** EventSponsor.logoUrl override (falls back to sponsor.logoUrl). */
  eventSponsorLogoUrl?: string | null;
  /** BoothSpace rows for this event sponsor. */
  booths: Array<{ status: string }>;
  virtualBooth: {
    headline?: string | null;
    body?: string | null;
    assetCount?: number;
  } | null;
  /**
   * Effective benefit count (tier ∪ add-ons). When 0, benefits_* items are omitted.
   */
  benefitCount: number;
  /** How many of those benefits have SponsorBenefitStatus.completed === true. */
  benefitsCompletedCount: number;
};

/**
 * Build sponsor success checklist from EventSponsor, booths, virtual booth,
 * and benefit fulfillment. AFTER omitted — no ROI model to derive.
 */
export function buildSponsorSuccessChecklist(
  input: SponsorSuccessInput
): SuccessChecklist {
  const href = `/sponsor/${input.eventSponsorId}`;
  const items: SuccessChecklistItem[] = [];

  const logo =
    presentText(input.eventSponsorLogoUrl) ||
    presentText(input.sponsor.logoUrl);
  const company = presentText(input.sponsor.companyName);
  const companyProfileDone = company && logo;
  items.push({
    id: 'company_profile',
    title: 'Complete company profile',
    description:
      'Company name and logo appear on the prospectus, floor plan, and public sponsor page.',
    href,
    phase: 'before',
    done: companyProfileDone,
    optional: false,
  });

  const boothAssigned = input.booths.some((b) => b.status === 'ASSIGNED');
  items.push({
    id: 'booth_assigned',
    title: 'Booth assigned',
    description: boothAssigned
      ? 'Your physical booth is assigned on the floor plan.'
      : 'Pick and confirm a booth space from the available inventory.',
    href,
    phase: 'before',
    done: boothAssigned,
    optional: false,
  });

  const vb = input.virtualBooth;
  const virtualDone = Boolean(
    vb &&
      (presentText(vb.headline) ||
        presentText(vb.body) ||
        (vb.assetCount ?? 0) > 0)
  );
  items.push({
    id: 'virtual_booth',
    title: 'Set up virtual booth',
    description:
      'Add a headline, body, or assets so attendees can explore your brand online.',
    href,
    phase: 'before',
    done: virtualDone,
    optional: false,
  });

  if (input.benefitCount > 0) {
    const started = input.benefitsCompletedCount > 0;
    items.push({
      id: 'benefits_started',
      title: 'Start fulfilling benefits',
      description: started
        ? `You have completed ${input.benefitsCompletedCount} of ${input.benefitCount} benefits.`
        : 'Mark the first sponsored benefit complete as you deliver it.',
      href,
      phase: 'before',
      done: started,
      optional: false,
    });

    const fulfilled =
      input.benefitsCompletedCount >= input.benefitCount &&
      input.benefitCount > 0;
    items.push({
      id: 'benefits_fulfilled',
      title: 'Fulfill all benefits',
      description: fulfilled
        ? 'All promised benefits are marked complete.'
        : `Complete remaining benefits (${input.benefitsCompletedCount}/${input.benefitCount}).`,
      href,
      phase: 'during',
      done: fulfilled,
      optional: false,
    });
  }

  return finalizeChecklist('sponsor', items);
}
