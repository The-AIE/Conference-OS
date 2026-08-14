/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Zod helpers at the API route boundary (CONVENTIONS.md §1.1).
 *
 * Callers:
 *   const parsed = await parseBody(schema, request);
 *   if (parsed instanceof Response) return parsed;
 *
 * Mirrors `validateApiKey`, which also returns `Response` on failure.
 */

import type { z } from "zod";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-auth";
import {
  ERROR_CODES,
  errorResponse,
  errorResponseFromUnknown,
} from "@/lib/errors";
import {
  paginationFromQuery,
  paginationQuerySchema,
  type PaginationParams,
} from "@/lib/schemas";

export type ParseEnvelope = "default" | "v1" | "legacy";

export type ParseOptions = {
  /**
   * `/api/v1/**` keeps the `{success, data, meta, error}` envelope.
   * Check-in keeps `{success, message}`. Everywhere else uses `{error, code}`.
   */
  envelope?: ParseEnvelope;
  /** Override the first Zod issue message. */
  message?: string;
};

function firstIssueMessage(
  error: z.ZodError,
  fallback: string
): string {
  return error.issues[0]?.message || fallback;
}

function validationResponse(
  message: string,
  envelope: ParseEnvelope
): Response {
  if (envelope === "v1") {
    return apiError(message, ERROR_CODES.ERR_API_001.httpStatus, "ERR_API_001");
  }
  if (envelope === "legacy") {
    return NextResponse.json(
      { success: false, message },
      { status: ERROR_CODES.ERR_API_001.httpStatus }
    );
  }
  return errorResponse("ERR_API_001", { message });
}

function invalidJsonResponse(envelope: ParseEnvelope): Response {
  if (envelope === "v1") {
    return apiError(
      "Invalid JSON in request body",
      ERROR_CODES.ERR_API_003.httpStatus,
      "ERR_API_003"
    );
  }
  if (envelope === "legacy") {
    return NextResponse.json(
      { success: false, message: "Invalid JSON in request body" },
      { status: ERROR_CODES.ERR_API_003.httpStatus }
    );
  }
  return errorResponse("ERR_API_003");
}

/**
 * Next.js control-flow errors (`redirect()`, `notFound()`) must be rethrown
 * from route try/catch wrappers or they become a 500.
 */
export function isNextControlFlowError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const digest = (error as { digest?: unknown }).digest;
  if (typeof digest !== "string") return false;
  return (
    digest.startsWith("NEXT_REDIRECT") ||
    digest.startsWith("NEXT_NOT_FOUND") ||
    digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")
  );
}

/** Validate a request JSON body. Returns the typed value or a ready Response. */
export async function parseBody<T extends z.ZodType>(
  schema: T,
  request: Request,
  options: ParseOptions = {}
): Promise<z.infer<T> | Response> {
  const envelope = options.envelope ?? "default";
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return invalidJsonResponse(envelope);
  }
  const result = schema.safeParse(json);
  if (!result.success) {
    return validationResponse(
      options.message ?? firstIssueMessage(result.error, "Bad request"),
      envelope
    );
  }
  return result.data;
}

/** Validate URL query params (all values are strings). */
export function parseQuery<T extends z.ZodType>(
  schema: T,
  request: Request,
  options: ParseOptions = {}
): z.infer<T> | Response {
  const envelope = options.envelope ?? "default";
  const url = new URL(request.url);
  const raw: Record<string, string> = {};
  // First-value-wins matches URLSearchParams.get() / the pre-Batch-A
  // handlers. forEach without this guard would take the last duplicate.
  url.searchParams.forEach((value, key) => {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) {
      raw[key] = value;
    }
  });
  const result = schema.safeParse(raw);
  if (!result.success) {
    return validationResponse(
      options.message ?? firstIssueMessage(result.error, "Bad request"),
      envelope
    );
  }
  return result.data;
}

/** Validate a path param / already-extracted value. */
export function parseValue<T extends z.ZodType>(
  schema: T,
  value: unknown,
  options: ParseOptions = {}
): z.infer<T> | Response {
  const envelope = options.envelope ?? "default";
  const result = schema.safeParse(value);
  if (!result.success) {
    return validationResponse(
      options.message ?? firstIssueMessage(result.error, "Bad request"),
      envelope
    );
  }
  return result.data;
}

/** Shared pagination query, matching existing `paginationParams` behavior. */
export function parsePagination(
  request: Request,
  options: ParseOptions = {}
): PaginationParams | Response {
  const parsed = parseQuery(paginationQuerySchema, request, options);
  if (parsed instanceof Response) return parsed;
  return paginationFromQuery(parsed);
}

/**
 * Wrap Inngest / UploadThing (and similar) SDK handlers. Those adapters
 * return their own Response objects — including signature-failure shapes
 * and provider headers. A thrown Response is forwarded unchanged; only
 * unexpected throws become registry JSON.
 */
export async function wrapProviderHandler(
  run: () => Promise<Response>
): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    if (err instanceof Response) return err;
    return errorResponseFromUnknown(err);
  }
}
