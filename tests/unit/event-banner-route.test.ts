/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The banner route serves a stored image data URI only for a public
 * published or completed event. Every other state is 404, including an
 * empty decode. A check that cannot find the event does not serve bytes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findFirst } } }));

import { GET } from '@/app/api/events/[eventSlug]/banner/route';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function call(slug = 'summit') {
  return GET(new Request('http://localhost/api/events/summit/banner'), {
    params: Promise.resolve({ eventSlug: slug }),
  });
}

beforeEach(() => {
  findFirst.mockReset();
});

describe('GET /api/events/[eventSlug]/banner', () => {
  it('serves a public published data URI as image bytes', async () => {
    findFirst.mockResolvedValue({ bannerUrl: `data:image/png;base64,${PNG}` });
    const response = await call();
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
    expect(response.headers.get('cache-control')).toBe('public, max-age=300, s-maxage=300');
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        slug: 'summit',
        status: { in: ['PUBLISHED', 'COMPLETED'] },
        OR: [{ visibility: null }, { visibility: 'PUBLIC' }],
      },
      select: { bannerUrl: true },
    });
  });

  it('serves a completed event and a null visibility the same way', async () => {
    findFirst.mockResolvedValue({ bannerUrl: `data:image/jpeg;base64,${PNG}` });
    const response = await call('done');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
  });

  it.each([
    ['missing event', null],
    ['https url', { bannerUrl: 'https://cdn.example/banner.png' }],
    ['svg data uri', { bannerUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }],
    ['empty payload', { bannerUrl: 'data:image/png;base64,=' }],
    ['blank', { bannerUrl: '   ' }],
  ])('404s for %s', async (_label, row) => {
    findFirst.mockResolvedValue(row);
    const response = await call();
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not found');
  });
});
