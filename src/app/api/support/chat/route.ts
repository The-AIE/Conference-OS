/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { buildSystemPrompt, chatWithAgent } from "@/lib/agent";
import {
  screenUserInput,
  screenAgentOutput,
  safeRefusal,
  rateLimit,
  clientKey,
  MAX_INPUT_CHARS,
  MAX_MESSAGES_PER_SESSION,
} from "@/lib/agent-guardrails";
import { isSchedulePublished } from "@/lib/schedule-visibility";

async function apiResponse(data: unknown, meta?: Record<string, unknown>) {
  return new Response(
    JSON.stringify({
      success: true,
      data,
      meta,
      error: null,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }
  );
}

async function apiError(message: string, status: number = 400) {
  return new Response(
    JSON.stringify({
      success: false,
      data: null,
      error: message,
      meta: null,
    }),
    {
      status,
      headers: { "Content-Type": "application/json" },
    }
  );
}

export async function POST(request: NextRequest) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return new Response(
      JSON.stringify({
        success: false,
        data: null,
        error:
          'The support assistant is not available right now. Please email the event organizers.',
        meta: { reason: 'agent_unconfigured' },
      }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    );
  }

  try {
    const body = await request.json();
    const { message, sessionId, eventSlug } = body;

    if (!message || !eventSlug) {
      return await apiError(
        "Missing required fields: message, eventSlug",
        400
      );
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: {
        id: true,
        name: true,
        description: true,
        startDate: true,
        endDate: true,
        totalCapacity: true,
        agentEnabled: true,
        agentName: true,
        agentContext: true,
        supportEmail: true,
        scheduleStatus: true,
        venue: {
          select: {
            id: true,
            name: true,
            address: true,
            city: true,
            state: true,
            zip: true,
            parkingInfo: true,
            wifiNetwork: true,
            accessibilityInfo: true,
            rooms: {
              select: {
                id: true,
                name: true,
                capacity: true,
                floor: true,
              },
            },
          },
        },
        ticketTypes: {
          select: {
            id: true,
            name: true,
            description: true,
            price: true,
            quantity: true,
            sold: true,
          },
        },
        sessions: {
          where: { isPublished: true },
          select: {
            id: true,
            title: true,
            description: true,
            startTime: true,
            endTime: true,
            speakerName: true,
            sessionType: true,
            room: { select: { id: true, name: true } },
            track: { select: { name: true } },
          },
          orderBy: { startTime: "asc" },
        },
        faqItems: {
          where: { isPublished: true },
          select: {
            id: true,
            question: true,
            answer: true,
            category: true,
          },
          orderBy: { displayOrder: "asc" },
        },
      },
    });

    if (!event) {
      return await apiError("Event not found", 404);
    }

    // Guardrail: agent must be enabled for this event.
    if (!event.agentEnabled) {
      return new Response(
        JSON.stringify({
          success: false,
          data: null,
          error: event.supportEmail
            ? `The support assistant is turned off for this event. Please email ${event.supportEmail}.`
            : "The support assistant is turned off for this event. Please contact the organizers.",
          meta: { reason: "agent_disabled" },
        }),
        { status: 503, headers: { "Content-Type": "application/json" } }
      );
    }

    const agentName = event.agentName || "Conference Assistant";

    // Guardrail: per-IP rate limit (soft, in-memory).
    const rl = rateLimit(clientKey(request, event.id), Date.now());
    if (!rl.ok) {
      return new Response(
        JSON.stringify({
          success: false,
          data: null,
          error: "You're sending messages a little too fast. Give me a moment and try again.",
          meta: { reason: "rate_limited" },
        }),
        { status: 429, headers: { "Content-Type": "application/json" } }
      );
    }

    // Resolve or create the chat session first (so we can log flagged attempts).
    let supportChat: { id: string } | null = null;
    let isNewChat = false;

    if (sessionId) {
      const found = await prisma.supportChat.findUnique({
        where: { id: sessionId },
        select: { id: true, eventId: true },
      });

      if (!found || found.eventId !== event.id) {
        return await apiError("Invalid session ID", 400);
      }
      supportChat = { id: found.id };
    } else {
      supportChat = await prisma.supportChat.create({
        data: { eventId: event.id },
        select: { id: true },
      });
      isNewChat = true;
    }

    // Guardrail: input screening (length + prompt-injection / jailbreak) via
    // shared input-security helpers (through agent-guardrails).
    const screen = screenUserInput(message);
    if (!screen.ok) {
      // Length limit gets a specific, honest message; everything else gets the
      // generic safe refusal (so probing does not reveal what was detected).
      const refusal =
        screen.reason === "too-long"
          ? `That message is a bit long — please keep it under ${MAX_INPUT_CHARS} characters and try again.`
          : safeRefusal(agentName, event.supportEmail);

      // Record the attempt and flag the chat for organizer review (unless it
      // was just an empty/too-long message, which isn't an attack).
      const isAttack = !["empty", "too-long", "invalid-type"].includes(
        screen.reason || ""
      );
      await prisma.supportMessage.create({
        data: {
          chatId: supportChat.id,
          role: "USER",
          content: String(message).slice(0, MAX_INPUT_CHARS),
        },
      });
      await prisma.supportMessage.create({
        data: { chatId: supportChat.id, role: "ASSISTANT", content: refusal },
      });
      if (isAttack) {
        await prisma.supportChat.update({
          where: { id: supportChat.id },
          data: { flagged: true, flagReason: screen.reason },
        });
      }

      return await apiResponse(
        { sessionId: supportChat.id, message: refusal, escalated: false },
        { created: isNewChat, blocked: isAttack }
      );
    }

    // Only the sanitized, injection-screened text reaches the model / DB.
    const safeMessage = screen.message ?? String(message).slice(0, MAX_INPUT_CHARS);

    const existingMessages = await prisma.supportMessage.findMany({
      where: { chatId: supportChat.id },
      orderBy: { createdAt: "asc" },
      select: { id: true, role: true, content: true },
    });

    // Guardrail: hard cap on messages per session (DB-backed, survives serverless).
    const userTurns = existingMessages.filter((m) => m.role === "USER").length;
    if (userTurns >= MAX_MESSAGES_PER_SESSION) {
      const msg = event.supportEmail
        ? `We've covered a lot in this chat! For anything more, please email ${event.supportEmail} so a person can help.`
        : "We've covered a lot in this chat! For anything more, please reach out to the event organizers directly.";
      return await apiResponse(
        { sessionId: supportChat.id, message: msg, escalated: false },
        { created: isNewChat, reason: "session_limit" }
      );
    }

    const systemPrompt = buildSystemPrompt({
      name: event.name,
      agentName,
      agentContext: event.agentContext,
      venue: event.venue,
      ticketTypes: event.ticketTypes,
      sessions: isSchedulePublished(event.scheduleStatus) ? event.sessions : [],
      faqItems: event.faqItems,
    });

    const messages = [
      ...existingMessages.map((msg) => ({
        role: msg.role.toLowerCase() as "user" | "assistant",
        content: msg.content,
      })),
      { role: "user" as const, content: safeMessage },
    ];

    const agentResponse = await chatWithAgent(systemPrompt, messages);

    // Guardrail: output screening — catch a leaked system prompt.
    const screened = screenAgentOutput(
      agentResponse.message,
      agentName,
      event.supportEmail
    );
    const assistantContent = screened.text;
    const escalated = agentResponse.shouldEscalate && !screened.leaked;

    await prisma.supportMessage.create({
      data: { chatId: supportChat.id, role: "USER", content: safeMessage },
    });

    await prisma.supportMessage.create({
      data: { chatId: supportChat.id, role: "ASSISTANT", content: assistantContent },
    });

    if (escalated) {
      await prisma.supportChat.update({
        where: { id: supportChat.id },
        data: { escalated: true, escalatedAt: new Date() },
      });
    }
    if (screened.leaked) {
      await prisma.supportChat.update({
        where: { id: supportChat.id },
        data: { flagged: true, flagReason: "prompt-leak-blocked" },
      });
    }

    return await apiResponse(
      {
        sessionId: supportChat.id,
        message: assistantContent,
        escalated,
      },
      { created: isNewChat }
    );
  } catch (error) {
    console.error("POST /api/support/chat error:", error);
    if (error instanceof SyntaxError) {
      return await apiError("Invalid JSON in request body", 400);
    }
    return await apiError("Failed to process chat message", 500);
  }
}
