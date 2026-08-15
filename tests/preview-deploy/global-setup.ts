/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { request } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { previewStorageStatePath } from './storage-state';

export default async function previewGlobalSetup(): Promise<void> {
  const baseURL = process.env.BASE_URL?.trim();
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  if (!baseURL || !bypass) {
    throw new Error(
      'BASE_URL and VERCEL_AUTOMATION_BYPASS_SECRET are required for preview smoke.',
    );
  }

  const preview = new URL(baseURL);
  const api = await request.newContext({
    baseURL: preview.origin,
    extraHTTPHeaders: {
      'x-vercel-protection-bypass': bypass,
      'x-vercel-set-bypass-cookie': 'true',
    },
  });

  try {
    // Do not follow a redirect while the secret header is attached. Vercel
    // returns the domain-scoped bypass cookie on this first response.
    const response = await api.get('/', { maxRedirects: 0, timeout: 30_000 });
    if (response.status() >= 400) {
      throw new Error(
        `Vercel bypass bootstrap failed with HTTP ${response.status()}.`,
      );
    }

    const state = await api.storageState();
    const cookies = state.cookies.filter((cookie) => {
      const domain = cookie.domain.replace(/^\./, '').toLowerCase();
      const host = preview.hostname.toLowerCase();
      return host === domain || host.endsWith(`.${domain}`);
    });
    if (cookies.length === 0) {
      throw new Error(
        'Vercel bypass bootstrap returned no cookie for the preview origin.',
      );
    }

    const statePath = previewStorageStatePath();
    await mkdir(dirname(statePath), { recursive: true });
    await writeFile(
      statePath,
      JSON.stringify({ cookies, origins: [] }),
      { encoding: 'utf8', mode: 0o600 },
    );
  } finally {
    await api.dispose();
  }
}
