/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';

import { prisma } from '@/lib/db';
import {
  getDiscountCodePageWithClient,
  getRegistrationPageWithClient,
} from '@/lib/ticketing-data';
import type {
  DiscountCodeQuery,
  RegistrationQuery,
} from '@/lib/ticketing-query';

export function getRegistrationPage(
  eventId: string,
  query: RegistrationQuery
) {
  return getRegistrationPageWithClient(prisma, eventId, query);
}

export function getDiscountCodePage(
  eventId: string,
  query: DiscountCodeQuery
) {
  return getDiscountCodePageWithClient(prisma, eventId, query);
}
