/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { buildSystemPrompt, chatWithAgent } from "@/lib/agent";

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
        agentName: true,
        agentContext: true,
        venue: {
          select: {
            id: true,
            name: true,
            address: true,
            city: true,
            state: true,
            zip: true,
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

    let supportChat = null;
    let isNewChat = false;

    if (sessionId) {
      supportChat = await prisma.supportChat.findUnique({
        where: { id: sessionId },
        select: { id: true, eventId: true },
      });

      if (!supportChat || supportChat.eventId !== event.id) {
        return await apiError("Invalid session ID", 400);
      }
    } else {
      supportChat = await prisma.supportChat.create({
        data: {
          eventId: event.id,
        },
        select: { id: true },
      });
      isNewChat = true;
    }

    const existingMessages = await prisma.supportMessage.findMany({
      where: { chatId: supportChat.id },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        role: true,
        content: true,
      },
    });

    const systemPrompt = buildSystemPrompt({
      name: event.name,
      agentName: event.agentName || "Conference Assistant",
      agentContext: event.agentContext,
      venue: event.venue,
      ticketTypes: event.ticketTypes,
      sessions: event.sessions,
      faqItems: event.faqItems,
    });

    const messages = [
      ...existingMessages.map((msg) => ({
        role: msg.role.toLowerCase() as "user" | "assistant",
        content: msg.content,
      })),
      {
        role: "user" as const,
        content: message,
      },
    ];

    const agentResponse = await chatWithAgent(systemPrompt, messages);

    await prisma.supportMessage.create({
      data: {
        chatId: supportChat.id,
        role: "USER",
        content: message,
      },
    });

    const assistantContent = agentResponse.message;
    const escalated = agentResponse.shouldEscalate;

    await prisma.supportMessage.create({
      data: {
        chatId: supportChat.id,
        role: "ASSISTANT",
        content: assistantContent,
      },
    });

    if (escalated) {
      await prisma.supportChat.update({
        where: { id: supportChat.id },
        data: { escalated: true },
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
