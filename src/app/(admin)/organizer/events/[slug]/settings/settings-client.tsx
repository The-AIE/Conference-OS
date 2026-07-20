'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Event, Venue, Room, TicketType, Track, EventPolicy, FaqItem } from '@prisma/client';
import EventDetailsSection from './sections/event-details';
import VenueAndRoomsSection from './sections/venue-and-rooms';
import TicketsSection from './sections/tickets';
import CfpConfigSection from './sections/cfp-config';
import PoliciesSection from './sections/policies';
import BrandingSection from './sections/branding';
import TrackingSection from './sections/tracking';
import EspIntegrationSection from './sections/esp-integration';
import SlackIntegrationSection from './sections/slack-integration';
import AiAgentSection from './sections/ai-agent';
import KnowledgeBaseSection from './sections/knowledge-base';
import DangerZoneSection from './sections/danger-zone';
import DemoModeSection from './sections/demo-mode';
import type { SlackSettingsDto } from '@/lib/integrations/slack';

type EventWithRelations = Event & {
  venue: (Venue & { rooms: Room[] }) | null;
  ticketTypes: TicketType[];
  tracks: (Track & { room: Room | null })[];
  customPolicies: EventPolicy[];
  faqItems: FaqItem[];
};

interface SettingsPageClientProps {
  event: EventWithRelations;
  venues: (Venue & { rooms: Room[] })[];
  slackSettings: SlackSettingsDto;
  initialTab?: string;
}

type SectionTab = 'event-details' | 'branding' | 'tracking' | 'venue-rooms' | 'tickets' | 'cfp' | 'policies' | 'esp' | 'slack' | 'agent' | 'knowledge' | 'demo-mode' | 'danger-zone';

const SECTIONS: { id: SectionTab; label: string }[] = [
  { id: 'event-details', label: 'Event Details' },
  { id: 'branding', label: 'Branding & Theme' },
  { id: 'tracking', label: 'Tracking & Pixels' },
  { id: 'venue-rooms', label: 'Venue & Rooms' },
  { id: 'tickets', label: 'Tickets' },
  { id: 'cfp', label: 'CFP Config' },
  { id: 'policies', label: 'Policies' },
  { id: 'esp', label: 'ESP Integration' },
  { id: 'slack', label: 'Slack' },
  { id: 'agent', label: 'AI Agent' },
  { id: 'knowledge', label: 'Knowledge Base' },
  { id: 'demo-mode', label: 'Demo Mode' },
  { id: 'danger-zone', label: 'Danger Zone' },
];

function isSectionTab(value: string | undefined): value is SectionTab {
  return SECTIONS.some((section) => section.id === value);
}

export default function SettingsPageClient({ event, venues, slackSettings, initialTab }: SettingsPageClientProps) {
  const [activeTab, setActiveTab] = useState<SectionTab>(
    isSectionTab(initialTab) ? initialTab : 'event-details',
  );

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-white">{event.name}</h1>
        <p className="mt-2 text-gray-400">Manage event settings and configuration</p>
      </div>

      <div className="flex gap-8">
        {/* Sidebar Navigation */}
        <aside className="w-48 flex-shrink-0">
          <nav className="space-y-1">
            {SECTIONS.map((section) => (
              <button
                key={section.id}
                onClick={() => setActiveTab(section.id)}
                className={`w-full text-left px-4 py-2 rounded-md text-sm font-medium transition-colors ${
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
        <main className="flex-1 min-h-screen">
          {activeTab === 'event-details' && (
            <EventDetailsSection event={event} />
          )}
          {activeTab === 'branding' && (
            <BrandingSection event={event} />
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
          {activeTab === 'esp' && (
            <EspIntegrationSection event={event} />
          )}
          {activeTab === 'slack' && (
            <SlackIntegrationSection
              eventId={event.id}
              initialSettings={slackSettings}
            />
          )}
          {activeTab === 'agent' && (
            <AiAgentSection event={event} />
          )}
          {activeTab === 'knowledge' && (
            <KnowledgeBaseSection eventId={event.id} faqItems={event.faqItems} />
          )}
          {activeTab === 'demo-mode' && (
            <DemoModeSection event={event} />
          )}
          {activeTab === 'danger-zone' && (
            <DangerZoneSection event={event} />
          )}
        </main>
      </div>
    </div>
  );
}
