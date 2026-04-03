'use client';

import { ReactNode } from 'react';
import { ChatWidget } from './components/chat-widget';

interface EventWrapperProps {
  eventSlug: string;
  agentName: string;
  agentEnabled: boolean;
  children: ReactNode;
}

export function EventWrapper({
  eventSlug,
  agentName,
  agentEnabled,
  children,
}: EventWrapperProps) {
  return (
    <>
      {children}
      {agentEnabled && <ChatWidget eventSlug={eventSlug} agentName={agentName} />}
    </>
  );
}
