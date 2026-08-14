/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { clerkSetup } from '@clerk/testing/playwright';

export default async function globalSetup(): Promise<void> {
  const secretKey = process.env.CLERK_SECRET_KEY;
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (
    !secretKey ||
    !publishableKey ||
    secretKey.includes('placeholder') ||
    publishableKey.includes('placeholder')
  ) {
    return;
  }

  await clerkSetup();
}
