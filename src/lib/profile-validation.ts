/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { z } from "zod";
import { httpUrlOrEmptySchema } from "@/lib/url-validation";

// PUT /api/profile payload. Every field is optional/nullable — a partial
// save (e.g. just city+state) must not fail validation. Empty string is
// treated as "clear this field" so an organizer can remove a stored link.
export const profileInputSchema = z.object({
  city: z.string().trim().max(120).optional().or(z.literal("")),
  state: z.string().trim().max(120).optional().or(z.literal("")),
  workplace: z.string().trim().max(200).optional().or(z.literal("")),
  jobTitle: z.string().trim().max(200).optional().or(z.literal("")),
  bio: z.string().trim().max(2000).optional().or(z.literal("")),
  avatarUrl: httpUrlOrEmptySchema("Profile photo", 500, "image"),
  xHandle: z
    .string()
    .trim()
    .max(50)
    .optional()
    .or(z.literal(""))
    .transform((v) => (v ? v.replace(/^@/, "") : v)),
  linkedinUrl: httpUrlOrEmptySchema("LinkedIn URL", 300),
  githubUrl: httpUrlOrEmptySchema("GitHub URL", 300),
  youtubeUrl: httpUrlOrEmptySchema("YouTube URL", 300),
  websiteUrl: httpUrlOrEmptySchema("Website URL", 300),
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
