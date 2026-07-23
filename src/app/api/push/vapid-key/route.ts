/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from 'next/server';
import {
  getVapidPublicKey,
  isValidVapidPublicKey,
  isWebPushConfigured,
} from '@/lib/web-push';

/**
 * Public VAPID application-server key for PushManager.subscribe.
 * Never returns the private key.
 */
export async function GET() {
  if (!isWebPushConfigured()) {
    return NextResponse.json(
      { configured: false, publicKey: null },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }

  const publicKey = getVapidPublicKey();
  if (!isValidVapidPublicKey(publicKey)) {
    return NextResponse.json(
      {
        configured: false,
        publicKey: null,
        error: 'VAPID_PUBLIC_KEY is set but is not a valid P-256 key',
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }

  return NextResponse.json(
    { configured: true, publicKey },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}
