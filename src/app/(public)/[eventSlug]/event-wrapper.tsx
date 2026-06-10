'use client';

import { ReactNode } from 'react';
import { ChatWidget } from './components/chat-widget';

interface EventWrapperProps {
  eventSlug: string;
  agentName: string;
  agentEnabled: boolean;
  agentGreeting?: string | null;
  supportEmail?: string | null;
  children: ReactNode;
}

export function EventWrapper({
  eventSlug,
  agentName,
  agentEnabled,
  agentGreeting,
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
          supportEmail={supportEmail}
        />
      )}
    </>
  );
}
