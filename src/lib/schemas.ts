/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared field validators for API-boundary and form schemas.
 *
 * Pure consolidation of shapes already repeated across the existing zod
 * files. Do not invent stricter rules here — compose these instead of
 * re-declaring `z.string().min(1).max(200)` (and the other repeats).
 */

import { z } from "zod";
import {
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
} from "@/lib/list-pagination";

/** Required short identifier / name: `z.string().min(1).max(200)`. */
export const shortText = z.string().min(1).max(200);

/** Trimmed required short text (vendor / partner / expense line names). */
export const shortTextTrimmed = z.string().trim().min(1).max(200);

/**
 * Optional/nullable medium description, matching the repeated
 * `z.string().max(2000).optional().nullable()` shape.
 */
export const mediumText = z.string().max(2000).optional().nullable();

/** Path / query slug. Same bounds as `shortText`. */
export const slugParam = shortText;

/** Opaque id / token path segment with the same 1–200 bound. */
export const idParam = shortText;

/**
 * Loose required field matching a hand-rolled `if (!value)` check:
 * any truthy value passes (string, number, object, …). Empty string,
 * 0, false, null, and undefined fail.
 */
export const requiredTruthy = z
  .custom<unknown>((value) => Boolean(value), { message: "Required" });

/** Required non-empty trimmed string (`typeof x === "string" && x.trim()`). */
export const requiredTrimmedString = z.string().trim().min(1);

const optionalIntString = z
  .string()
  .regex(/^-?\d+$/, "Invalid number")
  .refine((value) => Number.isSafeInteger(Number.parseInt(value, 10)), {
    message: "Invalid number",
  })
  .optional();

/**
 * Hard ceiling on derived `skip`. Individual `page` / `perPage` can each
 * be a safe integer whose product is not, or whose offset is far past any
 * legitimate list. There is no reason to paginate past this.
 */
export const MAX_PAGINATION_SKIP = 1_000_000;

function paginationNumbers(query: {
  page?: string;
  perPage?: string;
}): { page: number; perPage: number; skip: number } {
  const page = Math.max(1, Number.parseInt(query.page ?? "1", 10));
  const perPage = Math.min(
    MAX_LIST_PAGE_SIZE,
    Math.max(
      1,
      Number.parseInt(query.perPage ?? String(DEFAULT_LIST_PAGE_SIZE), 10)
    )
  );
  return { page, perPage, skip: (page - 1) * perPage };
}

function paginationSkipIsAllowed(skip: number): boolean {
  return Number.isSafeInteger(skip) && skip <= MAX_PAGINATION_SKIP;
}

/**
 * Query-string pagination, matching `paginationParams` in `api-auth.ts`
 * for omitted values: `page` default 1 (min 1), `perPage` default 50
 * (clamped 1–100), `sortBy` default `createdAt`, `sortDir` default `desc`.
 *
 * Present-but-malformed `page` / `perPage` / `sortDir` are rejected
 * (422) rather than silently defaulted. Digit strings that parse past
 * `Number.MAX_SAFE_INTEGER` (including values that become `Infinity`)
 * are rejected the same way — they must not reach Prisma.
 *
 * The derived `skip = (page - 1) * perPage` is also bounded: it must
 * itself be a safe integer and at most `MAX_PAGINATION_SKIP`. A pair of
 * individually-safe inputs whose product overflows (or pages past the
 * ceiling) is a 422, not a Prisma `skip`.
 */
export const paginationQuerySchema = z
  .object({
    page: optionalIntString,
    perPage: optionalIntString,
    sortBy: z.string().optional(),
    sortDir: z.enum(["asc", "desc"]).optional(),
  })
  .superRefine((query, ctx) => {
    const { skip } = paginationNumbers(query);
    if (!paginationSkipIsAllowed(skip)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid number",
        path: ["page"],
      });
    }
  });

export type PaginationParams = {
  page: number;
  perPage: number;
  skip: number;
  sortBy: string;
  sortDir: "asc" | "desc";
};

export function paginationFromQuery(
  query: z.infer<typeof paginationQuerySchema>
): PaginationParams {
  const { page, perPage, skip } = paginationNumbers(query);
  return {
    page,
    perPage,
    skip,
    sortBy: query.sortBy || "createdAt",
    sortDir: query.sortDir ?? "desc",
  };
}
