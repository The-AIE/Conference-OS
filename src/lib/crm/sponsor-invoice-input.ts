/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";

const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return (
      !value.startsWith("0000") &&
      !Number.isNaN(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  });
const reference = z
  .string()
  .trim()
  .refine((value) => [...value].length <= 120)
  .nullish()
  .transform((value) => value || null);

export const sponsorInvoiceInput = z.union([
  z
    .object({ invoiceSentDate: calendarDate, invoiceReference: reference })
    .strict(),
  z
    .object({
      invoiceSentDate: z.null(),
      invoiceReference: z.null().optional().default(null),
    })
    .strict(),
]);
