/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { beforeEach, describe, expect, it, vi } from 'vitest';

const prisma = vi.hoisted(() => ({
  event: { findFirst: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma }));

import { GET } from '@/app/api/events/[eventSlug]/banner/route';

const HELLO = Buffer.from('hello');
const PNG = 'data:image/png;base64,aGVsbG8=';
const PNG_BYTES =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function call(slug: string) {
  return GET(new Request(`http://localhost/api/events/${slug}/banner`), {
    params: Promise.resolve({ eventSlug: slug }),
  });
}

describe('GET /api/events/{eventSlug}/banner', () => {
  beforeEach(() => {
    prisma.event.findFirst.mockReset();
  });

  it('asks for the same published public events the directory lists', async () => {
    prisma.event.findFirst.mockResolvedValue(null);
    const response = await call('summit');
    expect(response.status).toBe(404);
    expect(prisma.event.findFirst).toHaveBeenCalledWith({
      where: {
        slug: 'summit',
        status: { in: ['PUBLISHED', 'COMPLETED'] },
        ...publicEventListingWhere(),
      },
      select: { bannerUrl: true },
    });
  });

  it('serves an allowlisted data URI as that image type and nothing else', async () => {
    prisma.event.findFirst.mockResolvedValue({ bannerUrl: `  ${PNG}  ` });
    const response = await call('summit');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=300, s-maxage=300',
    );
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes).toEqual(HELLO);
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
  });

  it('serves a public published png data URI as those image bytes', async () => {
    prisma.event.findFirst.mockResolvedValue({
      bannerUrl: `data:image/png;base64,${PNG_BYTES}`,
    });
    const response = await call('summit');
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=300, s-maxage=300',
    );
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('serves a jpeg data URI as image/jpeg', async () => {
    prisma.event.findFirst.mockResolvedValue({
      bannerUrl: `data:image/jpeg;base64,${PNG_BYTES}`,
    });
    const response = await call('done');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
  });

  it('decodes whitespace inside the base64 payload and lowercases the type', async () => {
    prisma.event.findFirst.mockResolvedValue({
      bannerUrl: 'data:image/JPEG;base64,aGVs bG8=',
    });
    const response = await call('summit');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(HELLO);
  });

  it('404s a missing event, a remote URL, svg, html, and a parameterized data URI', async () => {
    for (const bannerUrl of [
      null,
      '',
      '   ',
      'https://cdn.example/banner.png',
      'data:image/svg+xml;base64,aGVsbG8=',
      'data:image/svg+xml;base64,PHN2Zy8+',
      'data:text/html;base64,aGVsbG8=',
      'data:image/png;charset=utf-8;base64,aGVsbG8=',
      'data:image/png;base64,',
    ]) {
      prisma.event.findFirst.mockResolvedValueOnce(
        bannerUrl === null ? null : { bannerUrl },
      );
      const response = await call('summit');
      expect(response.status, String(bannerUrl)).toBe(404);
      expect(await response.text()).toBe('Not found');
    }
  });

  it('fails closed when the event lookup throws', async () => {
    prisma.event.findFirst.mockRejectedValue(new Error('db down'));
    await expect(call('summit')).rejects.toThrow('db down');
  });
});
