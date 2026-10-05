'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReactNode } from 'react';
import { ChatWidget } from './components/chat-widget';

interface EventWrapperProps {
  eventSlug: string;
  agentName: string;
  agentEnabled: boolean;
  agentGreeting?: string | null;
  agentAvatarUrl?: string | null;
  supportEmail?: string | null;
  children: ReactNode;
}

export function EventWrapper({
  eventSlug,
  agentName,
  agentEnabled,
  agentGreeting,
  agentAvatarUrl,
  supportEmail,
  children,
}: EventWrapperProps) {
  return (
    <>
      {children}
      {agentEnabled && (
        <ChatWidget
          eventSlug={eventSlug}
          agentName={agentName}
          agentGreeting={agentGreeting}
          agentAvatarUrl={agentAvatarUrl}
          supportEmail={supportEmail}
        />
      )}
    </>
  );
}
