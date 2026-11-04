/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import { isValidEmail } from "@/lib/input-security";

export const ORGANIZER_EMAIL_INTEGRATION_ID = "organizer-email-notifications";

export const organizerEmailSettingsInputSchema = z
  .object({
    recipients: z
      .array(
        z
          .string()
          .trim()
          .refine(isValidEmail, "Enter valid email addresses.")
          .transform((email) => email.toLowerCase()),
      )
      .max(10, "Use at most 10 recipients.")
      .transform((emails) => [...new Set(emails)]),
    registrations: z.boolean(),
    cfp: z.boolean(),
  })
  .strict()
  .refine(
    (value) =>
      !(value.registrations || value.cfp) || value.recipients.length > 0,
    {
      message: "Add at least one recipient before enabling notifications.",
    },
  );

const storedSchema = z.object({
  recipients: z.array(z.string().refine(isValidEmail)).max(10),
  registrations: z.boolean(),
  cfp: z.boolean(),
  registrationsSince: z.string().datetime().nullable(),
  cfpSince: z.string().datetime().nullable(),
});

export type OrganizerEmailSettings = z.infer<typeof storedSchema>;

export function parseOrganizerEmailSettings(
  config: unknown,
): OrganizerEmailSettings {
  const parsed = storedSchema.safeParse(config);
  if (!parsed.success)
    return {
      recipients: [],
      registrations: false,
      cfp: false,
      registrationsSince: null,
      cfpSince: null,
    };
  return parsed.data;
}

export function nextOrganizerEmailSettings(
  previous: OrganizerEmailSettings,
  input: z.infer<typeof organizerEmailSettingsInputSchema>,
  now: Date,
): OrganizerEmailSettings {
  return {
    ...input,
    registrationsSince: input.registrations
      ? (previous.registrations && previous.registrationsSince) ||
        now.toISOString()
      : null,
    cfpSince: input.cfp
      ? (previous.cfp && previous.cfpSince) || now.toISOString()
      : null,
  };
}
