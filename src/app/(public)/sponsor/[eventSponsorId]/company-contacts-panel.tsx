'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Users } from 'lucide-react';
import OrgPartnerContactsPanel from '@/components/organizer/org-partner-contacts-panel';
import type { OrgPartnerContactView } from '@/lib/org-partner-contacts-core';
import {
  addSponsorContactAction,
  removeSponsorContactAction,
  updateSponsorContactAction,
} from './contacts-actions';

interface Props {
  eventSponsorId: string;
  contacts: OrgPartnerContactView[];
  embeddedName: string | null;
  embeddedEmail: string | null;
}

export default function CompanyContactsPanel({ eventSponsorId, contacts, embeddedName, embeddedEmail }: Props) {
  // The server refuses an edit or delete if the row no longer holds the address shown here.
  const shownEmail = (id: string) => contacts.find(row => row.id === id)?.email ?? '';
  return (
    <section className="mt-8 rounded-xl border border-gray-200 bg-white p-4 text-gray-900 sm:p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Users className="h-5 w-5 text-[#0055FF]" aria-hidden />
        Company contacts
      </h2>
      <p className="mt-2 text-sm text-gray-600">
        Contacts apply to your company across events. Adding a contact does not give them portal
        access; the event organizer sends invitations. Removing a contact, or changing their email,
        ends the portal access that came from their invitation, once no other contact has that
        email. That includes your own.
      </p>
      <div className="mt-4 rounded-xl bg-gray-900 p-4">
        <OrgPartnerContactsPanel
          contacts={contacts}
          embeddedName={embeddedName}
          embeddedEmail={embeddedEmail}
          onAdd={(input) => addSponsorContactAction(eventSponsorId, input)}
          onUpdate={(id, input) => updateSponsorContactAction(eventSponsorId, id, input, shownEmail(id))}
          onDelete={(id) => removeSponsorContactAction(eventSponsorId, id, shownEmail(id))}
        />
      </div>
    </section>
  );
}
