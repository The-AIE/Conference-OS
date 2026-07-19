/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { z } from "zod";

// PUT /api/profile payload. Every field is optional/nullable — a partial
// save (e.g. just city+state) must not fail validation. Empty string is
// treated as "clear this field" (matches the scholarship application form's
// convention: z.string().url().optional().or(z.literal(''))).
export const profileInputSchema = z.object({
  city: z.string().trim().max(120).optional().or(z.literal("")),
  state: z.string().trim().max(120).optional().or(z.literal("")),
  workplace: z.string().trim().max(200).optional().or(z.literal("")),
  jobTitle: z.string().trim().max(200).optional().or(z.literal("")),
  bio: z.string().trim().max(2000).optional().or(z.literal("")),
  avatarUrl: z
    .string()
    .trim()
    .url("Please enter a valid URL")
    .max(500)
    .refine((value) => /^https?:\/\//i.test(value), "Profile photo must use HTTP or HTTPS")
    .optional()
    .or(z.literal("")),
  xHandle: z
    .string()
    .trim()
    .max(50)
    .optional()
    .or(z.literal(""))
    .transform((v) => (v ? v.replace(/^@/, "") : v)),
  linkedinUrl: z.string().trim().url("Please enter a valid URL").max(300).optional().or(z.literal("")),
  githubUrl: z.string().trim().url("Please enter a valid URL").max(300).optional().or(z.literal("")),
  youtubeUrl: z.string().trim().url("Please enter a valid URL").max(300).optional().or(z.literal("")),
  websiteUrl: z.string().trim().url("Please enter a valid URL").max(300).optional().or(z.literal("")),
});

export type ProfileInput = z.infer<typeof profileInputSchema>;

export type ProfileUpdateData = {
  [K in keyof ProfileInput]?: string | null;
};

export type ParseProfileInputResult =
  | { success: true; data: ProfileUpdateData }
  | { success: false; error: string };

// Validates a raw PUT body and converts it into a Prisma-ready update object:
// each field is either a trimmed non-empty string or null (clears the field).
// Fields the caller omitted entirely are left out of the result so a partial
// PUT doesn't clobber fields it didn't send.
export function parseProfileInput(body: unknown): ParseProfileInputResult {
  const result = profileInputSchema.safeParse(body);
  if (!result.success) {
    return {
      success: false,
      error: result.error.issues[0]?.message || "Invalid profile data",
    };
  }

  const data: ProfileUpdateData = {};
  for (const [key, value] of Object.entries(result.data) as [keyof ProfileInput, string | undefined][]) {
    if (value === undefined) continue;
    data[key] = value === "" ? null : value;
  }
  return { success: true, data };
}
