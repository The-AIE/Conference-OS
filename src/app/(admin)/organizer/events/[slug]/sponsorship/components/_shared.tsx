'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { SponsorTier, SponsorBenefit, SponsorAddOn, EventSponsorAddOn, BoothSpace, EventSponsor, OrgPartnerContact, Sponsor, SponsorBenefitStatus, VirtualBooth, VirtualBoothOffer, VirtualBoothAsset } from "@prisma/client";
import type {
  InventoryItem,
  InventoryKpis,
} from "@/lib/services/sponsorship-read";

export type TierFull = SponsorTier & {
  benefitItems: SponsorBenefit[];
  _count: { eventSponsors: number };
};

export type AddOnFull = SponsorAddOn & {
  purchases: (EventSponsorAddOn & { eventSponsor: EventSponsor & { sponsor: Sponsor } })[];
};

export type BoothFull = BoothSpace & {
  eventSponsor: (EventSponsor & { sponsor: Sponsor }) | null;
};

export type EventSponsorFull = EventSponsor & {
  sponsor: Sponsor & { contacts: OrgPartnerContact[] };
  tier: SponsorTier & { benefitItems: SponsorBenefit[] };
  benefitStatuses: SponsorBenefitStatus[];
  addOns: (EventSponsorAddOn & { addOn: SponsorAddOn })[];
  booths: BoothSpace[];
  virtualBooth: (VirtualBooth & { offers: VirtualBoothOffer[]; assets: VirtualBoothAsset[] }) | null;
};

export type CompUsageView = {
  allotment: number;
  claimed: number;
  open: number;
  remaining: number;
  used: number;
  summaryLabel: string;
  tierTicketsIncluded: number;
  overrideAllotment: number | null;
};

export type TicketTypeOption = {
  id: string;
  name: string;
  isComped: boolean;
  price: number;
};

export interface Props {
  eventId: string;
  slug: string;
  tiers: TierFull[];
  addOns: AddOnFull[];
  booths: BoothFull[];
  eventSponsors: EventSponsorFull[];
  inventoryItems: InventoryItem[];
  inventoryKpis: InventoryKpis;
  showProspectusAvailability: boolean;
  compUsageBySponsor: Record<string, CompUsageView>;
  ticketTypes: TicketTypeOption[];
}

export const dollars = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export const emptyTierForm = {
  name: '',
  description: '',
  kind: 'LEVEL' as 'LEVEL' | 'ORGANIZING' | 'MEDIA',
  price: '',
  maxSponsors: '',
  boothIncluded: false,
  boothSizeOptions: '',
  ticketsIncluded: '0',
  emailMailings: '0',
};

export const emptyBenefitForm = {
  name: '',
  description: '',
  quantity: '',
  displayOrder: '0',
  alsoGrantedByAddOnIds: [] as string[],
};

export const emptyAddOnForm = { name: '', description: '', price: '', inventory: '1' };

export const emptyBoothForm = { sizeLabel: '10x10', prefix: '', startNumber: '101', count: '10', price: '' };

export const emptySponsorForm = {
  companyName: '',
  contactName: '',
  contactEmail: '',
  website: '',
  logoUrl: '',
  tierId: '',
};

export type RunFn = (
  fn: () => Promise<{ success: boolean; error?: string }>,
  opts?: { onSuccess?: () => void }
) => void;

export type VenueLayoutOption = {
  id: string;
  name: string;
  floorPlanUrl: string | null;
  booths: {
    id: string;
    boothNumber: string;
    sizeLabel: string;
  }[];
};
