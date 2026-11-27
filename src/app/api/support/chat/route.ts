/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createLogger } from "@/lib/logger";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { buildSystemPrompt, chatWithAgent } from "@/lib/agent";
import { isNextControlFlowError, parseBody } from "@/lib/api-validation";
import { assertNotBot } from "@/lib/bot-protection";
import { prisma } from "@/lib/db";
import { errorResponse, errorResponseFromUnknown } from "@/lib/errors";
import { requiredTruthy } from "@/lib/schemas";
import {
  screenUserInput,
  screenHistoryForReplay,
  screenAgentOutput,
  safeRefusal,
  MAX_INPUT_CHARS,
  MAX_MESSAGES_PER_SESSION,
  RATE_LIMIT_MAX,
  RATE_LIMIT_WINDOW_MS,
} from "@/lib/agent-guardrails";
import { isSchedulePublished } from "@/lib/schedule-visibility";
import {
  SUPPORT_CHAT_OWNERSHIP_COOKIE,
  bindSupportChatSession,
  clientOwnsSupportChatSession,
  supportChatOwnershipCookieOptions,
} from "@/lib/support-chat-session";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";

const log = createLogger("support-chat-route");

type JsonBody = {
  success: boolean;
  data: unknown;
  meta: Record<string, unknown> | null;
  error: string | null;
};

function jsonResponse(
  body: JsonBody,
  status: number,
  ownershipToken?: string | null
): NextResponse {
  const res = NextResponse.json(body, { status });
  if (ownershipToken) {
    res.cookies.set(
      SUPPORT_CHAT_OWNERSHIP_COOKIE,
      ownershipToken,
      supportChatOwnershipCookieOptions()
    );
  }
  return res;
}

function apiResponse(
  data: unknown,
  meta?: Record<string, unknown>,
  ownershipToken?: string | null
) {
  return jsonResponse(
    {
      success: true,
      data,
      meta: meta ?? null,
      error: null,
    },
    200,
    ownershipToken
  );
}

const chatBodySchema = z
  .object({
    message: requiredTruthy,
    eventSlug: requiredTruthy,
    sessionId: z.unknown().optional(),
  })
  .passthrough();

export async function POST(request: NextRequest) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return errorResponse("ERR_INT_001", {
      message:
        "The support assistant is not available right now. Please email the event organizers.",
      extra: {
        success: false,
        data: null,
        meta: { reason: "agent_unconfigured" },
      },
    });
  }

  try {
    const body = await parseBody(chatBodySchema, request, {
      message: "Missing required fields: message, eventSlug",
    });
    if (body instanceof Response) return body;
    const { message, sessionId, eventSlug } = body;

    // Private / password-gated events: same unlock as public pages.
    const { requirePublicEventAccess } = await import(
      "@/lib/public-event-access"
    );
    const access = await requirePublicEventAccess(
      request,
      eventSlug as string
    );
    if (!access.ok) {
      return access.response;
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug as string },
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
      return errorResponse("ERR_API_002", { message: "Event not found" });
    }

    // Guardrail: agent must be enabled for this event.
    if (!event.agentEnabled) {
      return errorResponse("ERR_INT_001", {
        message: event.supportEmail
          ? `The support assistant is turned off for this event. Please email ${event.supportEmail}.`
          : "The support assistant is turned off for this event. Please contact the organizers.",
        extra: {
          success: false,
          data: null,
          meta: { reason: "agent_disabled" },
        },
      });
    }

    const agentName = event.agentName || "Conference Assistant";

    // Guardrail: durable per-IP spend-bearing AI limit (#688).
    const rl = await checkRateLimit({
      bucket: `public:support-chat:${event.id}`,
      key: clientIpFromRequest(request),
      limit: RATE_LIMIT_MAX,
      windowMs: RATE_LIMIT_WINDOW_MS,
      failOpenOnBackendError: false,
    });
    if (!rl.allowed) {
      return jsonResponse(
        {
          success: false,
          data: null,
          error:
            "You're sending messages a little too fast. Give me a moment and try again.",
          meta: { reason: "rate_limited" },
        },
        429
      );
    }

    // #951: LLM-backed — real $ cost per bot-driven call. Additive to the
    // durable per-IP rate limit above, checked before any DB/agent work.
    const bot = await assertNotBot();
    if (!bot.ok) {
      return errorResponse("ERR_AUTH_002", {
        message: bot.error,
        extra: {
          success: false,
          data: null,
          meta: { reason: "bot_detected" },
        },
      });
    }

    const existingOwnership = request.cookies.get(
      SUPPORT_CHAT_OWNERSHIP_COOKIE
    )?.value;

    // Resolve or create the chat session first (so we can log flagged attempts).
    // Ownership: resume requires a valid signed ownership cookie for sessionId
    // in addition to the eventId match (#508).
    let supportChat: { id: string } | null = null;
    let isNewChat = false;
    let ownershipToken: string | null = null;

    if (sessionId) {
      if (typeof sessionId !== "string" || !sessionId) {
        return errorResponse("ERR_API_001", { message: "Invalid session ID" });
      }

      const found = await prisma.supportChat.findUnique({
        where: { id: sessionId },
        select: { id: true, eventId: true },
      });

      if (!found || found.eventId !== event.id) {
        return errorResponse("ERR_API_001", { message: "Invalid session ID" });
      }

      if (!clientOwnsSupportChatSession(existingOwnership, found.id)) {
        // Same public error as a bad id — do not confirm the session exists.
        return errorResponse("ERR_API_001", { message: "Invalid session ID" });
      }

      supportChat = { id: found.id };
      // Refresh TTL / re-issue cookie so long-lived chats stay bound.
      ownershipToken = bindSupportChatSession(existingOwnership, found.id);
    } else {
      supportChat = await prisma.supportChat.create({
        data: { eventId: event.id },
        select: { id: true },
      });
      isNewChat = true;
      ownershipToken = bindSupportChatSession(existingOwnership, supportChat.id);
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

      return apiResponse(
        { sessionId: supportChat.id, message: refusal, escalated: false },
        { created: isNewChat, blocked: isAttack },
        ownershipToken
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
      return apiResponse(
        { sessionId: supportChat.id, message: msg, escalated: false },
        { created: isNewChat, reason: "session_limit" },
        ownershipToken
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

    // Refused attempts are stored raw for organizer review, so stored history
    // is re-screened before it is replayed to the model.
    const messages = [
      ...screenHistoryForReplay(
        existingMessages.map((msg) => ({
          role: msg.role.toLowerCase() as "user" | "assistant",
          content: msg.content,
        }))
      ),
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

    return apiResponse(
      {
        sessionId: supportChat.id,
        message: assistantContent,
        escalated,
      },
      { created: isNewChat },
      ownershipToken
    );
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error("POST /api/support/chat error:", error);
    return errorResponseFromUnknown(error, "ERR_API_004", {
      message: "Failed to process chat message",
    });
  }
}
