/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Anthropic from "@anthropic-ai/sdk";

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

interface EventContext {
  name: string;
  agentName: string;
  agentContext?: string | null;
  faqItems: Array<{ question: string; answer: string; category?: string | null }>;
  sessions: Array<{
    title: string;
    speakerName?: string | null;
    startTime: Date;
    endTime: Date;
    track?: { name: string } | null;
    room?: { name: string } | null;
  }>;
  ticketTypes: Array<{ name: string; price: number; quantity: number; sold: number }>;
  venue?: {
    name: string;
    address: string;
    city: string;
    state: string;
    parkingInfo?: string | null;
    wifiNetwork?: string | null;
    accessibilityInfo?: string | null;
  } | null;
}

export function buildSystemPrompt(event: EventContext): string {
  const faqSection = event.faqItems
    .map((f) => `Q: ${f.question}\nA: ${f.answer}`)
    .join("\n\n");

  const scheduleSection = event.sessions
    .map(
      (s) =>
        `- ${s.title}${s.speakerName ? ` by ${s.speakerName}` : ""} (${new Date(s.startTime).toLocaleString()} - ${new Date(s.endTime).toLocaleString()})${s.track ? ` [${s.track.name}]` : ""}${s.room ? ` in ${s.room.name}` : ""}`
    )
    .join("\n");

  const ticketSection = event.ticketTypes
    .map(
      (t) =>
        `- ${t.name}: $${(t.price / 100).toFixed(2)} (${t.quantity - t.sold} remaining of ${t.quantity})`
    )
    .join("\n");

  const venueSection = event.venue
    ? `Venue: ${event.venue.name}, ${event.venue.address}, ${event.venue.city}, ${event.venue.state}
${event.venue.parkingInfo ? `Parking: ${event.venue.parkingInfo}` : ""}
${event.venue.wifiNetwork ? `Wi-Fi: ${event.venue.wifiNetwork}` : ""}
${event.venue.accessibilityInfo ? `Accessibility: ${event.venue.accessibilityInfo}` : ""}`
    : "";

  return `You are ${event.agentName}, the AI support assistant for ${event.name}.

Your role is to help attendees, speakers, and sponsors with questions about the event. Be friendly, concise, and helpful.

${event.agentContext ? `Additional context: ${event.agentContext}` : ""}

FREQUENTLY ASKED QUESTIONS:
${faqSection || "No FAQs configured yet."}

SCHEDULE:
${scheduleSection || "Schedule not yet published."}

TICKETS:
${ticketSection || "No tickets configured yet."}

${venueSection}

RULES:
- Answer questions based on the information provided above
- If you don't know the answer, say so honestly and suggest they contact the organizers
- If someone needs human help or is upset, include [ESCALATE] at the start of your response
- Never make up information about the event
- Be warm and enthusiastic about the event
- Keep responses concise — 2-3 sentences when possible`;
}

export async function chatWithAgent(
  systemPrompt: string,
  messages: Array<{ role: "user" | "assistant"; content: string }>
) {
  const response = await anthropic.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 500,
    system: systemPrompt,
    messages,
  });

  const text =
    response.content[0].type === "text" ? response.content[0].text : "";
  const shouldEscalate = text.includes("[ESCALATE]");
  const cleanMessage = text.replace("[ESCALATE]", "").trim();

  return { message: cleanMessage, shouldEscalate };
}
