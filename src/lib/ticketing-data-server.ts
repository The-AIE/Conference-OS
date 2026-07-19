/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
