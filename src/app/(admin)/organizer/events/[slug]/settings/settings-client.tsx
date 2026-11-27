'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from 'react';
import type {
  Event,
  EventPageConfig,
  EventJustificationConfig,
  EventTestimonial,
  Venue,
  Room,
  TicketType,
  Track,
  EventPolicy,
  FaqItem,
} from '@prisma/client';
import EventDetailsSection, {
  type LegalGoLiveWarning,
} from './sections/event-details';
import VenueAndRoomsSection from './sections/venue-and-rooms';
import TicketsSection from './sections/tickets';
import CfpConfigSection from './sections/cfp-config';
import PoliciesSection from './sections/policies';
import BrandingSection from './sections/branding';
import type { SiteIcons } from '@/lib/site-favicon';
import PublicPageSection from './sections/public-page';
import TravelSection from './sections/travel';
import ConvinceYourBossSection from './sections/convince-your-boss';
import TrackingSection from './sections/tracking';
import SlackIntegrationSection from './sections/slack-integration';
import DiscordIntegrationSection from './sections/discord-integration';
import EmailNotificationsSection from './sections/email-notifications';
import { parseOrganizerEmailSettings, type OrganizerEmailSettings } from '@/lib/organizer-notifications/settings';
import AiAgentSection from './sections/ai-agent';
import KnowledgeBaseSection from './sections/knowledge-base';
import ReviewsSection from './sections/reviews';
import DangerZoneSection from './sections/danger-zone';
import VisibilitySection from './sections/visibility';
import CustomDomainSection from './sections/custom-domain';
import EmbedsSection from './sections/embeds';
import type { SlackSettingsDto } from '@/lib/integrations/slack';
import type { EmbedConfigDto } from '@/lib/embed-config';
import type { DiscordSettingsDto } from '@/lib/integrations/discord';
import type {
  AttendeeOrganizationDto,
  EventPageSectionDto,
} from './actions';
import type { SeededEventRow } from '@/lib/seed-provenance';

type EventWithRelations = Event & {
  venue: (Venue & { rooms: Room[] }) | null;
  ticketTypes: TicketType[];
  tracks: (Track & { room: Room | null })[];
  customPolicies: EventPolicy[];
  faqItems: FaqItem[];
  pageConfig: EventPageConfig | null;
  justificationConfig: EventJustificationConfig | null;
  /** #116: whether a password hash is stored (never the hash itself). */
  hasAccessPassword: boolean;
};

interface SettingsPageClientProps {
  siteIcons?: SiteIcons | null;
  event: EventWithRelations;
  venues: (Venue & { rooms: Room[] })[];
  slackSettings: SlackSettingsDto;
  discordSettings: DiscordSettingsDto;
  emailNotificationSettings?: OrganizerEmailSettings;
  emailNotificationsConfigured?: boolean;
  emailNotificationsReadOnly?: boolean;
  testimonials: EventTestimonial[];
  embedConfigs: EmbedConfigDto[];
  /** #322: curated attendee orgs for the public hero marquee. */
  attendeeOrganizations?: AttendeeOrganizationDto[];
  /** #1213: public landing section order + visibility rows. */
  pageSections?: EventPageSectionDto[];
  initialTab?: string;
  /** #1131: warn on Published when required legal docs are not go-live ready. */
  legalGoLive?: LegalGoLiveWarning;
  /** #1425: seeded rows for this event (same query as the publish gate). */
  seededRows?: SeededEventRow[];
}

type SectionTab =
  | 'event-details'
  | 'visibility'
  | 'branding'
  | 'public-page'
  | 'travel'
  | 'convince-your-boss'
  | 'tracking'
  | 'venue-rooms'
  | 'tickets'
  | 'cfp'
  | 'policies'
  | 'slack'
  | 'embeds'
  | 'custom-domain'
  | 'discord'
  | 'email-notifications'
  | 'agent'
  | 'knowledge'
  | 'reviews'
  | 'danger-zone';

const SECTIONS: { id: SectionTab; label: string }[] = [
  { id: 'event-details', label: 'Event Details' },
  { id: 'visibility', label: 'Visibility' },
  { id: 'branding', label: 'Branding & Theme' },
  { id: 'public-page', label: 'Public page' },
  { id: 'travel', label: 'Travel' },
  { id: 'convince-your-boss', label: 'Convince Your Boss' },
  { id: 'custom-domain', label: 'Custom domain' },
  { id: 'tracking', label: 'Tracking & Pixels' },
  { id: 'venue-rooms', label: 'Venue & Rooms' },
  { id: 'tickets', label: 'Tickets' },
  { id: 'cfp', label: 'CFP Config' },
  { id: 'policies', label: 'Policies' },
  // ESP moved to Site Admin (#728) — not an organizer settings tab.
  { id: 'slack', label: 'Slack' },
  { id: 'embeds', label: 'Embeds' },
  { id: 'discord', label: 'Discord' },
  { id: 'email-notifications', label: 'Email notifications' },
  { id: 'agent', label: 'AI Agent' },
  { id: 'knowledge', label: 'Knowledge Base' },
  { id: 'reviews', label: 'Reviews' },
  // Demo Mode moved to Site Admin (#741) — not an organizer settings tab.
  { id: 'danger-zone', label: 'Danger Zone' },
];

function isSectionTab(value: string | undefined): value is SectionTab {
  return SECTIONS.some((section) => section.id === value);
}

export default function SettingsPageClient({
  siteIcons,
  event,
  venues,
  slackSettings,
  discordSettings,
  emailNotificationSettings = parseOrganizerEmailSettings(null),
  emailNotificationsConfigured = false,
  emailNotificationsReadOnly = false,
  testimonials,
  embedConfigs,
  attendeeOrganizations = [],
  pageSections = [],
  initialTab,
  legalGoLive,
  seededRows = [],
}: SettingsPageClientProps) {
  const [activeTab, setActiveTab] = useState<SectionTab>(
    isSectionTab(initialTab) ? initialTab : 'event-details',
  );

  return (
    <div>
      <header className="mb-8">
        <p className="text-sm font-medium text-gray-400">{event.name}</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-white">Settings</h1>
        <p className="mt-2 text-sm text-gray-400">
          Event details, branding, integrations, and program configuration.
        </p>
      </header>

      <div className="flex flex-col gap-8 lg:flex-row">
        {/* Sidebar Navigation */}
        <aside className="w-full shrink-0 lg:w-48">
          <nav className="space-y-1" aria-label="Settings sections">
            {SECTIONS.map((section) => (
              <button
                key={section.id}
                type="button"
                onClick={() => setActiveTab(section.id)}
                aria-current={activeTab === section.id ? 'page' : undefined}
                className={`w-full rounded-md px-4 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                  activeTab === section.id
                    ? 'bg-blue-600 text-white'
                    : 'text-gray-300 hover:bg-gray-700 hover:text-white'
                }`}
              >
                {section.label}
              </button>
            ))}
          </nav>
        </aside>

        {/* Main Content */}
        <main className="min-h-screen min-w-0 flex-1">
          {activeTab === 'event-details' && (
            <EventDetailsSection
              event={event}
              legalGoLive={legalGoLive}
              seededRows={seededRows}
            />
          )}
          {activeTab === 'visibility' && (
            <VisibilitySection
              event={{
                id: event.id,
                slug: event.slug,
                visibility: event.visibility,
                hasAccessPassword: event.hasAccessPassword,
              }}
            />
          )}
          {activeTab === 'branding' && (
            <BrandingSection event={event} siteIcons={siteIcons} />
          )}
          {activeTab === 'public-page' && (
            <PublicPageSection
              event={event}
              pageConfig={event.pageConfig}
              pageSections={pageSections}
              attendeeOrganizations={attendeeOrganizations}
            />
          )}
          {activeTab === 'travel' && (
            <TravelSection
              event={{ id: event.id, slug: event.slug }}
              pageConfig={event.pageConfig}
              venue={event.venue}
              venueSettingsHref={`/organizer/events/${event.slug}/settings?tab=venue-rooms`}
            />
          )}
          {activeTab === 'convince-your-boss' && (
            <ConvinceYourBossSection
              event={event}
              justificationConfig={event.justificationConfig}
            />
          )}
          {activeTab === 'custom-domain' && (
            <CustomDomainSection
              eventId={event.id}
              initialDomain={event.customDomain}
            />
          )}
          {activeTab === 'tracking' && (
            <TrackingSection event={event} />
          )}
          {activeTab === 'venue-rooms' && (
            <VenueAndRoomsSection event={event} venues={venues} />
          )}
          {activeTab === 'tickets' && (
            <TicketsSection event={event} />
          )}
          {activeTab === 'cfp' && (
            <CfpConfigSection event={event} />
          )}
          {activeTab === 'policies' && (
            <PoliciesSection event={event} />
          )}
          {activeTab === 'slack' && (
            <SlackIntegrationSection
              eventId={event.id}
              initialSettings={slackSettings}
            />
          )}
          {activeTab === 'embeds' && (
            <EmbedsSection eventId={event.id} initialConfigs={embedConfigs} />
          )}
          {activeTab === 'discord' && (
            <DiscordIntegrationSection
              eventId={event.id}
              initialSettings={discordSettings}
            />
          )}
          {activeTab === 'agent' && (
            <AiAgentSection event={event} />
          )}
          {activeTab === 'email-notifications' && (
            <EmailNotificationsSection
              eventSlug={event.slug}
              initialSettings={emailNotificationSettings}
              configured={emailNotificationsConfigured}
              readOnly={emailNotificationsReadOnly}
            />
          )}
          {activeTab === 'knowledge' && (
            <KnowledgeBaseSection eventId={event.id} faqItems={event.faqItems} />
          )}
          {activeTab === 'reviews' && (
            <ReviewsSection event={event} testimonials={testimonials} />
          )}
          {activeTab === 'danger-zone' && (
            <DangerZoneSection event={event} />
          )}
        </main>
      </div>
    </div>
  );
}
